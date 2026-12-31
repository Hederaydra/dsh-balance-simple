/**
 * Host half of 余额插件简约版.
 *
 * Besides the Client's direct `account.getBalance` Remote, this half registers
 * one authenticated, read-only route that reads the Host-only DeepSeek
 * account session and returns today's official Platform spend per currency.
 * Credentials never reach the browser.
 */
import { StatusError, beijingRange, collectTodaySpend, statusErrorCode } from './usage.js';

export const inject = ['webServer'];

const TODAY_SPEND_ROUTE = '/dsh-balance-simple/today-spend';
const CACHE_TTL_MS = 15_000;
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

export function apply(ctx) {
  let cached = null;
  let inFlight = null;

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

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TODAY_SPEND_ROUTE,
    auth: 'required',
    resource: async (request) => {
      let force = false;
      try {
        force = new URL(request.url).searchParams.get('refresh') === '1';
      } catch {
        force = false;
      }
      try {
        return jsonResponse(200, await load(force));
      } catch (error) {
        const code = statusErrorCode(error, 'internal');
        if (code === 'internal') console.error('[dsh-balance-simple] today-spend request failed');
        return jsonResponse(httpStatusFor(code), { ok: false, error: { code } });
      }
    },
  }), 'dsh-balance-simple: today-spend route');
}

export { StatusError };
