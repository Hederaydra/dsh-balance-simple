/**
 * Host-side DeepSeek Platform daily-spend collection.
 *
 * The browser never sees the account session token. This module reads the
 * Host-only platform session, queries Platform's timezone-aware per-key cost
 * series for the current Beijing month, and returns only sanitized totals.
 */

export const BEIJING_OFFSET_SECONDS = 28800;
const BEIJING_OFFSET_MS = BEIJING_OFFSET_SECONDS * 1000;
const USAGE_TIMEOUT_MS = 15_000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/** A classified failure whose code is safe to send to the browser. */
export class StatusError extends Error {
  constructor(code) {
    super(code);
    this.name = 'StatusError';
    this.code = code;
  }
}

export function statusErrorCode(error, fallback = 'internal') {
  return error instanceof StatusError ? error.code : fallback;
}

function isObject(value) {
  return value !== null && typeof value === 'object';
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/**
 * Current Beijing (UTC+8, no DST) calendar day and month boundaries.
 *
 * @param {Date|number} [now]
 * @returns {{
 *   year: number, month: number, day: number,
 *   date: string, monthKey: string,
 *   dayStartSec: number, dayEndSec: number,
 *   monthStartSec: number, nextMonthStartSec: number
 * }}
 */
export function beijingRange(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) throw new StatusError('internal');
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dayStartMs = Date.UTC(year, month - 1, day) - BEIJING_OFFSET_MS;
  const monthStartMs = Date.UTC(year, month - 1, 1) - BEIJING_OFFSET_MS;
  const nextMonthStartMs = Date.UTC(year, month, 1) - BEIJING_OFFSET_MS;
  return {
    year,
    month,
    day,
    date: `${year}-${pad2(month)}-${pad2(day)}`,
    monthKey: `${year}-${pad2(month)}`,
    dayStartSec: Math.floor(dayStartMs / 1000),
    dayEndSec: Math.floor((dayStartMs + 86_400_000) / 1000),
    monthStartSec: Math.floor(monthStartMs / 1000),
    nextMonthStartSec: Math.floor(nextMonthStartMs / 1000),
  };
}

/** Accept finite numbers and non-empty decimal strings, never NaN or Infinity. */
export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '') return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function roundMoney(value) {
  return Math.round(value * 1e8) / 1e8;
}

/** Unwrap `{ code, data: { biz_code, biz_data } }` and classify business failures. */
export function parseEnvelope(body) {
  if (!isObject(body)) throw new StatusError('protocol');
  const code = body.code;
  if (code !== undefined && code !== null && code !== 0) {
    if (code === 40002 || code === 40003) throw new StatusError('auth');
    throw new StatusError('upstream');
  }
  const data = body.data;
  if (!isObject(data)) throw new StatusError('protocol');
  const bizCode = data.biz_code;
  if (bizCode !== undefined && bizCode !== null && bizCode !== 0) {
    if (bizCode === 40002 || bizCode === 40003) throw new StatusError('auth');
    throw new StatusError('upstream');
  }
  if (!Object.hasOwn(data, 'biz_data')) throw new StatusError('protocol');
  return data.biz_data;
}

function seriesRoots(biz) {
  if (Array.isArray(biz)) return biz.filter(isObject);
  if (!isObject(biz)) return [];
  if (Array.isArray(biz.series)) return [biz];
  if (Array.isArray(biz.data)) return biz.data.filter(isObject);
  return [];
}

/**
 * Sum the timezone-aware `/usage/by_api_key/cost` buckets for the requested
 * Beijing day and return per-currency totals without raw buckets or metadata.
 *
 * @param {unknown} payload - full Platform API envelope.
 * @param {number} dayStartSec
 * @param {number} dayEndSec
 * @returns {{ today: Record<string, number> }}
 */
export function parseUsageByKeyCost(payload, dayStartSec, dayEndSec) {
  const biz = parseEnvelope(payload);
  const roots = seriesRoots(biz);
  if (roots.length === 0) throw new StatusError('protocol');

  const totals = new Map();
  for (const entry of roots) {
    const currency = String(entry.currency ?? '').trim().toUpperCase() || 'CNY';
    if (!totals.has(currency)) totals.set(currency, { today: 0, month: 0 });
    const row = totals.get(currency);
    for (const series of Array.isArray(entry.series) ? entry.series : []) {
      if (!isObject(series)) continue;
      for (const bucket of Array.isArray(series.buckets) ? series.buckets : []) {
        if (!isObject(bucket)) continue;
        const amount = toNumber(bucket.cost);
        if (amount === null) continue;
        row.month += amount;
        const time = toNumber(bucket.time);
        if (time !== null && time >= dayStartSec && time < dayEndSec) row.today += amount;
      }
    }
  }
  if (totals.size === 0) throw new StatusError('protocol');
  const today = {};
  for (const [currency, row] of totals) today[currency] = roundMoney(row.today);
  return { today };
}

/**
 * Platform expects its client identity headers alongside the Host-only
 * account token, matching the account service's own Platform requests.
 */
function platformHeaders(session, origin) {
  const headers = {};
  if (isObject(session.requestHeaders)) {
    for (const [key, value] of Object.entries(session.requestHeaders)) {
      if (typeof value === 'string') headers[key] = value;
    }
  }
  const version = String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || '0.4.0-rc.2');
  const desktop = process.env.DSH_PROFILE === 'desktop';
  const platform = desktop
    ? process.platform === 'win32' ? 'desktop-win'
      : process.platform === 'darwin' ? 'desktop-mac' : 'desktop-linux'
    : 'web';
  let wireLocale = 'zh_CN';
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale || '';
    if (locale !== '' && !locale.toLowerCase().startsWith('zh')) wireLocale = 'en_US';
  } catch { /* keep zh_CN */ }
  Object.assign(headers, {
    'x-client-bundle-id': '',
    'x-client-platform': platform,
    'x-client-version': version,
    'x-client-locale': wireLocale,
    'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60),
    accept: 'application/json',
    origin,
    referer: `${origin}/usage`,
    'user-agent': USER_AGENT,
    'x-dsh-auth-token': session.token,
  });
  return headers;
}

async function fetchJson(url, headers, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new StatusError('timeout');
    }
    throw new StatusError('network');
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* ignore */ }
    if (response.status === 401 || response.status === 403) throw new StatusError('auth');
    throw new StatusError('upstream');
  }
  let text;
  try {
    text = await response.text();
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new StatusError('timeout');
    }
    throw new StatusError('network');
  }
  if (text === '') throw new StatusError('protocol');
  try {
    return JSON.parse(text);
  } catch {
    throw new StatusError('protocol');
  }
}

/**
 * Collect today's official Platform spend for the signed-in DSH account.
 * Throws StatusError codes for classified failures; never returns tokens or
 * raw response data to the caller.
 *
 * @param {{ account?: object, fetchImpl?: typeof fetch, now?: Date }} options
 * @returns {Promise<{ ok: true, date: string, month: string, updatedAt: string, today: Record<string, number> }>}
 */
export async function collectTodaySpend({ account, fetchImpl = fetch, now = new Date() } = {}) {
  if (!account || typeof account.getState !== 'function') throw new StatusError('no-account');
  let state;
  try {
    state = await account.getState();
  } catch {
    throw new StatusError('internal');
  }
  if (!state || state.status !== 'credential-stored') throw new StatusError('no-account');
  if (typeof account.getPlatformSession !== 'function') throw new StatusError('internal');

  let session;
  try {
    session = await account.getPlatformSession();
  } catch {
    throw new StatusError('auth');
  }
  if (!isObject(session) || typeof session.token !== 'string' || session.token === ''
    || typeof session.origin !== 'string') {
    throw new StatusError('auth');
  }
  let origin;
  try {
    const parsed = new URL(session.origin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('protocol');
    origin = parsed.origin;
  } catch {
    throw new StatusError('internal');
  }

  const range = beijingRange(now);
  const query = `?start=${range.monthStartSec}&end=${range.nextMonthStartSec}&tz=${BEIJING_OFFSET_SECONDS}`;
  const payload = await fetchJson(
    `${origin}/api/v0/usage/by_api_key/cost${query}`,
    platformHeaders(session, origin),
    fetchImpl,
  );
  const parsed = parseUsageByKeyCost(payload, range.dayStartSec, range.dayEndSec);
  return {
    ok: true,
    date: range.date,
    month: range.monthKey,
    updatedAt: now.toISOString(),
    today: parsed.today,
  };
}
