/**
 * Host half of 余额插件简约版.
 *
 * Besides the Client's direct `account.getBalance` Remote, this half registers
 * authenticated, read-only routes for today's official Platform spend and for
 * comparing the installed version with the public GitHub main-branch manifest.
 * Credentials never reach the browser.
 */
import { readFileSync } from 'node:fs';
import { StatusError, beijingRange, collectTodaySpend, statusErrorCode } from './usage.js';
import { collectUpdateCheck } from './update.js';

export const inject = ['webServer'];

const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
).version;
const TODAY_SPEND_ROUTE = '/dsh-balance-simple/today-spend';
const CHECK_UPDATE_ROUTE = '/dsh-balance-simple/check-update';
const CACHE_TTL_MS = 15_000;
const UPDATE_CACHE_TTL_MS = 600_000;
const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function httpStatusFor(code) {
  if (code === 'no-account') return 503;
  if (code === 'auth') return 401;
  if (code === 'timeout') return 504;
  if (code === 'network' || code === 'upstream' || code === 'protocol') return 502;
  return 500;
}

function wantsRefresh(request) {
  try {
    return new URL(request.url).searchParams.get('refresh') === '1';
  } catch {
    return false;
  }
}

export function apply(ctx) {
  let cached = null;
  let inFlight = null;
  let cachedUpdate = null;
  let updateInFlight = null;

  function load(force) {
    const today = beijingRange(new Date()).date;
    if (!force && cached !== null && cached.payload.date === today && Date.now() - cached.at < CACHE_TTL_MS) {
      return Promise.resolve(cached.payload);
    }
    if (inFlight !== null) return inFlight;
    const account = ctx.get('deepseekAccount');
    const request = collectTodaySpend({ account })
      .then((payload) => {
        cached = { at: Date.now(), payload };
        return payload;
      })
      .finally(() => {
        if (inFlight === request) inFlight = null;
      });
    inFlight = request;
    return request;
  }

  function loadUpdate(force) {
    if (!force && cachedUpdate !== null && Date.now() - cachedUpdate.at < UPDATE_CACHE_TTL_MS) {
      return Promise.resolve(cachedUpdate.payload);
    }
    if (updateInFlight !== null) return updateInFlight;
    const request = collectUpdateCheck({ currentVersion: PACKAGE_VERSION })
      .then((payload) => {
        cachedUpdate = { at: Date.now(), payload };
        return payload;
      })
      .finally(() => {
        if (updateInFlight === request) updateInFlight = null;
      });
    updateInFlight = request;
    return request;
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TODAY_SPEND_ROUTE,
    auth: 'required',
    resource: async (request) => {
      const force = wantsRefresh(request);
      try {
        return jsonResponse(200, await load(force));
      } catch (error) {
        const code = statusErrorCode(error, 'internal');
        if (code === 'internal') console.error('[dsh-balance-simple] today-spend request failed');
        return jsonResponse(httpStatusFor(code), { ok: false, error: { code } });
      }
    },
  }), 'dsh-balance-simple: today-spend route');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: CHECK_UPDATE_ROUTE,
    auth: 'required',
    resource: async (request) => {
      const force = wantsRefresh(request);
      try {
        return jsonResponse(200, await loadUpdate(force));
      } catch (error) {
        const code = statusErrorCode(error, 'internal');
        if (code === 'internal') console.error('[dsh-balance-simple] update-check request failed');
        return jsonResponse(httpStatusFor(code), { ok: false, error: { code } });
      }
    },
  }), 'dsh-balance-simple: check-update route');
}

export { StatusError };
