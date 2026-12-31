import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  beijingRange,
  collectTodaySpend,
  parseEnvelope,
  parseUsageByKeyCost,
  statusErrorCode,
  toNumber,
} from '../usage.js'

const SECRET_TOKEN = 'secret-account-token-must-not-leak'
const SECRET_COOKIE = 'deployment-cookie-must-not-leak'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function costEnvelope() {
  return {
    code: 0,
    data: {
      biz_code: 0,
      biz_data: {
        data: [
          {
            currency: 'CNY',
            series: [{
              buckets: [
                { time: 1798646399, cost: '2.50' }, // previous Beijing day
                { time: 1798646400, cost: '1.25' }, // 2026-12-31 00:00 Beijing
                { time: 1798732799, cost: '0.30' }, // 2026-12-31 23:59:59 Beijing
                { time: 1798732800, cost: '9.99' }, // next Beijing day
              ],
            }],
          },
          {
            currency: 'USD',
            series: [{ buckets: [{ time: 1798660000, cost: '4.20' }] }],
          },
        ],
      },
    },
  }
}

function accountFixture(overrides = {}) {
  return {
    async getState() {
      return { status: 'credential-stored' }
    },
    async getPlatformSession() {
      return {
        origin: 'https://platform.deepseek.com',
        token: SECRET_TOKEN,
        requestHeaders: { cookie: SECRET_COOKIE },
      }
    },
    ...overrides,
  }
}

test('Beijing range uses UTC+8 day and month boundaries', () => {
  const range = beijingRange(new Date('2026-12-31T04:00:00.000Z'))
  assert.equal(range.date, '2026-12-31')
  assert.equal(range.monthKey, '2026-12')
  assert.equal(range.dayStartSec, Date.UTC(2026, 11, 30, 16, 0, 0) / 1000)
  assert.equal(range.dayEndSec, Date.UTC(2026, 11, 31, 16, 0, 0) / 1000)
  assert.equal(range.monthStartSec, Date.UTC(2026, 10, 30, 16, 0, 0) / 1000)
  assert.equal(range.nextMonthStartSec, Date.UTC(2026, 11, 31, 16, 0, 0) / 1000)
  // 16:00 UTC is already the next day in Beijing.
  assert.equal(beijingRange(new Date('2026-12-31T16:30:00.000Z')).date, '2027-01-01')
  assert.equal(beijingRange(new Date('2026-12-31T16:30:00.000Z')).monthKey, '2027-01')
})

test('cost parser separates today from neighboring buckets and currencies', () => {
  const range = beijingRange(new Date('2026-12-31T04:00:00.000Z'))
  assert.deepEqual(parseUsageByKeyCost(costEnvelope(), range.dayStartSec, range.dayEndSec), {
    today: { CNY: 1.55, USD: 4.2 },
  })
})

test('cost parser accepts currency-grouped biz_data and always returns sanitized currency totals', () => {
  const range = beijingRange(new Date('2026-12-31T04:00:00.000Z'))
  const payload = {
    code: 0,
    data: {
      biz_code: 0,
      biz_data: [
        {
          currency: 'CNY',
          series: [{ buckets: [{ time: range.dayStartSec + 60, cost: '0.125' }] }],
        },
      ],
    },
  }
  assert.deepEqual(parseUsageByKeyCost(payload, range.dayStartSec, range.dayEndSec), {
    today: { CNY: 0.125 },
  })
  assert.equal(toNumber(' 1.5 '), 1.5)
  assert.equal(toNumber('NaN'), null)
  assert.equal(toNumber(Infinity), null)
})

test('business auth codes classify as auth and malformed envelopes as protocol', () => {
  assert.throws(() => parseEnvelope({ code: 40003 }), error => error.code === 'auth')
  assert.throws(
    () => parseEnvelope({ code: 0, data: { biz_code: 40002, biz_data: {} } }),
    error => error.code === 'auth',
  )
  assert.throws(() => parseEnvelope({ code: 0, data: { biz_code: 0 } }), error => error.code === 'protocol')
  assert.throws(() => parseEnvelope(null), error => error.code === 'protocol')
  assert.equal(statusErrorCode(new Error('x'), 'internal'), 'internal')
})

test('collectTodaySpend sends account headers, queries the Beijing month, and leaks no secrets', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return jsonResponse(costEnvelope())
  }
  const now = new Date('2026-12-31T04:00:00.000Z')
  const payload = await collectTodaySpend({ account: accountFixture(), fetchImpl, now })

  assert.equal(payload.ok, true)
  assert.equal(payload.date, '2026-12-31')
  assert.equal(payload.month, '2026-12')
  assert.deepEqual(payload.today, { CNY: 1.55, USD: 4.2 })
  assert.equal(JSON.stringify(payload).includes(SECRET_TOKEN), false)
  assert.equal(JSON.stringify(payload).includes(SECRET_COOKIE), false)

  assert.equal(calls.length, 1)
  const url = new URL(calls[0].url)
  assert.equal(url.origin, 'https://platform.deepseek.com')
  assert.equal(url.pathname, '/api/v0/usage/by_api_key/cost')
  assert.equal(url.searchParams.get('tz'), '28800')
  assert.equal(url.searchParams.get('start'), String(Date.UTC(2026, 10, 30, 16, 0, 0) / 1000))
  assert.equal(url.searchParams.get('end'), String(Date.UTC(2026, 11, 31, 16, 0, 0) / 1000))
  assert.equal(calls[0].init.headers['x-dsh-auth-token'], SECRET_TOKEN)
  assert.equal(calls[0].init.headers.cookie, SECRET_COOKIE)
  assert.equal(calls[0].init.headers.origin, 'https://platform.deepseek.com')
  assert.equal(calls[0].init.headers.referer, 'https://platform.deepseek.com/usage')
  assert.equal(calls[0].init.redirect, 'error')
})

test('collectTodaySpend classifies signed-out, auth, and upstream failures without leaking details', async () => {
  await assert.rejects(
    collectTodaySpend({ account: accountFixture({ async getState() { return { status: 'signed-out' } } }), fetchImpl: async () => { throw new Error('must not fetch') } }),
    error => error.code === 'no-account',
  )
  await assert.rejects(
    collectTodaySpend({ account: undefined, fetchImpl: async () => { throw new Error('must not fetch') } }),
    error => error.code === 'no-account',
  )
  await assert.rejects(
    collectTodaySpend({
      account: accountFixture({ async getPlatformSession() { throw new Error('expired') } }),
      fetchImpl: async () => { throw new Error('must not fetch') },
    }),
    error => error.code === 'auth',
  )
  await assert.rejects(
    collectTodaySpend({
      account: accountFixture(),
      fetchImpl: async () => new Response('denied', { status: 403 }),
    }),
    error => error.code === 'auth',
  )
  await assert.rejects(
    collectTodaySpend({
      account: accountFixture(),
      fetchImpl: async () => new Response('gateway', { status: 502 }),
    }),
    error => error.code === 'upstream',
  )
  await assert.rejects(
    collectTodaySpend({
      account: accountFixture(),
      fetchImpl: async () => new Response('not json', { status: 200 }),
    }),
    error => error.code === 'protocol',
  )
})
