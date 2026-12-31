import assert from 'node:assert/strict'
import { test } from 'node:test'

let registered
globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      registered = definition
    },
  },
}
await import('../client.js')

assert.ok(registered, 'client.js must register with window.__ModuleLoader__')
assert.equal(registered.id, 'dsh-balance-simple')

const reactStub = {
  createElement() { return null },
  useEffect() {},
  useId() { return 'test' },
  useRef() { return { current: null } },
  useState() { return [undefined, () => {}] },
}
const plugin = registered.factory(name => {
  if (name === 'react') return reactStub
  throw new Error(`unexpected browser module: ${name}`)
})
const core = plugin._internals

const beijing = text => Date.parse(`${text}+08:00`)
const pickSchedule = timestamp => {
  const state = core.scheduleAt(timestamp)
  const picked = {
    phase: state.phase,
    color: state.color,
    countdown: state.countdown,
    weekend: state.weekend,
    holiday: state.holiday,
  }
  if (state.nextPeakCountdown !== undefined) picked.nextPeakCountdown = state.nextPeakCountdown
  return picked
}

test('client plugin exposes the DSH slot registration contract', () => {
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'remote', 'remote:account'])
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(core.BALANCE_REFRESH_MS, 60_000)
  assert.equal(core.UPDATE_CHECK_MS, 6 * 60 * 60 * 1000)
  assert.deepEqual(core.UPDATE_RETRY_DELAYS_MS, [15_000, 60_000, 300_000])
  assert.equal(core.CHECK_UPDATE_URL, '/dsh-balance-simple/check-update')
  assert.equal(core.REPOSITORY_URL, 'https://github.com/Hederaydra/dsh-balance-simple')
})

// DSH's client locale service interpolates single-brace placeholders only:
// /\{(\w+)\}/g. Double braces would render literally in the live UI.
const renderTemplate = (template, params = {}) =>
  template.replace(/\{(\w+)\}/g, (whole, key) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : whole)

test('locale templates use DSH single-brace placeholders and render required copy', () => {
  for (const [language, dictionary] of Object.entries(core.MESSAGES)) {
    for (const [key, value] of Object.entries(dictionary)) {
      assert.equal(typeof value, 'string', `${language}.${key}`)
      assert.doesNotMatch(value, /\{\{|\}\}/, `${language}.${key} must not double braces`)
    }
  }

  const zh = core.MESSAGES.zh
  assert.equal(renderTemplate(zh.countdown, { time: '02:15:30' }), '距开演之刻还有 02:15:30')
  assert.equal(
    renderTemplate(zh.idle, { applause: '12:34:56' }),
    '开演之刻已至，此处应有 12:34:56 的掌声',
  )
  assert.equal(
    renderTemplate(zh.aria, {
      balance: '¥28.75',
      spend: '¥3.20',
      schedule: '开演之刻已至，此处应有 12:34:56 的掌声',
    }),
    'DeepSeek 余额 ¥28.75，今日用额 ¥3.20，开演之刻已至，此处应有 12:34:56 的掌声。点击刷新余额。',
  )
  assert.equal(
    renderTemplate(zh.ariaStale, {
      balance: '¥28.75',
      spend: '¥3.20',
      schedule: '距开演之刻还有 00:00:01',
    }),
    'DeepSeek 余额 ¥28.75（上次刷新失败，点击重试），今日用额 ¥3.20，距开演之刻还有 00:00:01。',
  )
  assert.equal(renderTemplate(zh.updated, { time: '22:30:00' }), '余额已更新，时间 22:30:00')
  assert.equal(zh.spendLabel, '今日用额')
  assert.match(zh.timerHint, /不增加 Token 支出/)
  assert.equal(renderTemplate(zh.updateUpToDate, { version: '1.1.0' }), '已是最新版本 v1.1.0')
  assert.equal(renderTemplate(zh.updateAvailableStatus, { version: '1.2.0' }), '发现新版本 v1.2.0')
  assert.equal(renderTemplate(zh.updateBadge, { version: '1.2.0' }), '更新 v1.2.0')
  assert.equal(renderTemplate(zh.updateBadgeTitle, { version: '1.2.0' }), '发现新版本 v1.2.0，点击打开 GitHub 仓库')
  assert.match(zh.updateHint, /每 6 小时/)
  assert.equal(zh.updateRetry, '重试')
  assert.equal(zh.updateCheck, '检查更新')

  const en = core.MESSAGES.en
  assert.equal(renderTemplate(en.countdown, { time: '00:00:01' }), 'Curtain up in 00:00:01')
  assert.equal(renderTemplate(en.idle, { applause: '02:00:00' }), 'Curtain up — applause in 02:00:00')
  assert.equal(
    renderTemplate(en.aria, {
      balance: '$5.00',
      spend: '$1.25',
      schedule: 'Curtain up — applause in 02:00:00',
    }),
    "DeepSeek balance $5.00, today's spend $1.25, Curtain up — applause in 02:00:00. Click to refresh balance.",
  )
  assert.equal(renderTemplate(en.updated, { time: '09:05:07' }), 'Balance updated at 09:05:07')
  assert.equal(renderTemplate(en.updateUpToDate, { version: '1.1.0' }), 'Up to date: v1.1.0')
  assert.equal(renderTemplate(en.updateBadge, { version: '1.2.0' }), 'Update v1.2.0')
  assert.match(en.updateHint, /every 6 hours/)
})

test('today-spend summary formats the matching CNY or USD symbol', () => {
  const ready = core.summarizeTodaySpend({ ok: true, today: { CNY: 12.345, USD: 4.2 } })
  assert.equal(ready.status, 'ready')
  assert.equal(core.todaySpendText(ready, 'CNY'), '¥12.34')
  assert.equal(core.todaySpendText(ready, 'USD'), '$4.20')

  const cnyOnly = core.summarizeTodaySpend({ ok: true, today: { CNY: 0 } })
  assert.equal(core.todaySpendText(cnyOnly, 'CNY'), '¥0.00')
  assert.equal(core.todaySpendText(cnyOnly, 'USD'), '$0.00')

  assert.deepEqual(core.summarizeTodaySpend({ ok: false }), { status: 'unavailable' })
  assert.deepEqual(core.summarizeTodaySpend({ ok: true, today: {} }), { status: 'unavailable' })
  assert.deepEqual(core.summarizeTodaySpend(null), { status: 'unavailable' })
  assert.equal(core.todaySpendText({ status: 'unavailable' }, 'CNY'), '--')
  assert.equal(core.todaySpendText({ status: 'loading' }, 'CNY'), '--')
})

test('update summary accepts sanitized versions and restricts links to the repository', () => {
  const ready = {
    ok: true,
    currentVersion: '1.1.0',
    latestVersion: '1.2.0',
    updateAvailable: true,
    releaseUrl: core.REPOSITORY_URL,
  }
  assert.deepEqual(core.summarizeUpdate(ready), {
    status: 'ready',
    currentVersion: '1.1.0',
    latestVersion: '1.2.0',
    updateAvailable: true,
    releaseUrl: core.REPOSITORY_URL,
  })
  assert.deepEqual(
    core.summarizeUpdate({ ...ready, updateAvailable: false, latestVersion: '1.1.0' }),
    {
      status: 'ready',
      currentVersion: '1.1.0',
      latestVersion: '1.1.0',
      updateAvailable: false,
      releaseUrl: core.REPOSITORY_URL,
    },
  )
  assert.equal(
    core.summarizeUpdate({ ...ready, releaseUrl: 'https://evil.example/release' }).releaseUrl,
    core.REPOSITORY_URL,
  )
  assert.equal(
    core.summarizeUpdate({ ...ready, releaseUrl: `${core.REPOSITORY_URL}/releases/latest` }).releaseUrl,
    `${core.REPOSITORY_URL}/releases/latest`,
  )
  for (const payload of [
    null,
    { ok: false, error: { code: 'upstream' } },
    { ...ready, currentVersion: 110 },
    { ...ready, latestVersion: '' },
    { ...ready, updateAvailable: 'yes' },
  ]) {
    assert.deepEqual(core.summarizeUpdate(payload), { status: 'error' })
  }
})

test('update checker calls the same-origin route and supports forced refresh', async () => {
  const originalFetch = globalThis.window.fetch
  const originalError = console.error
  const calls = []
  try {
    globalThis.window.fetch = async (url, init) => {
      calls.push({ url, init })
      if (url.includes('reject')) return { ok: false, status: 502 }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          currentVersion: '1.1.0',
          latestVersion: '1.2.0',
          updateAvailable: true,
          releaseUrl: 'https://github.com/Hederaydra/dsh-balance-simple',
        }),
      }
    }
    const readUpdate = core.makeUpdateChecker()
    assert.equal((await readUpdate(false)).updateAvailable, true)
    assert.equal(calls[0].url, core.CHECK_UPDATE_URL)
    assert.equal(calls[0].init.method, 'GET')
    assert.equal(calls[0].init.cache, 'no-store')
    assert.equal(calls[0].init.credentials, 'same-origin')
    assert.equal(calls[0].init.headers.accept, 'application/json')

    await readUpdate(true)
    assert.equal(calls[1].url, `${core.CHECK_UPDATE_URL}?refresh=1`)

    console.error = () => {}
    globalThis.window.fetch = async () => { throw new TypeError('offline') }
    assert.deepEqual(await readUpdate(false), { status: 'error' })
  } finally {
    console.error = originalError
    if (originalFetch === undefined) delete globalThis.window.fetch
    else globalThis.window.fetch = originalFetch
  }
})

test('clock formatting is zero-padded in local time', () => {
  const timestamp = new Date(2026, 0, 1, 9, 5, 7).getTime()
  assert.equal(core.formatClock(timestamp), '09:05:07')
})

test('duration formatting handles seconds and hours beyond a single day', () => {
  assert.equal(core.formatDuration(0), '00:00:00')
  assert.equal(core.formatDuration(1), '00:00:01')
  assert.equal(core.formatDuration(3723), '01:02:03')
  assert.equal(core.formatDuration(899999), '249:59:59')
  assert.equal(core.formatDuration(-5), '00:00:00')
})

test('morning peak counts down to 12:00 in seconds and flips to idle at 12:00', () => {
  assert.deepEqual(pickSchedule(beijing('2026-12-29T09:00:00')), {
    phase: 'peak', color: 'warn', countdown: '03:00:00', weekend: false, holiday: false,
  })
  assert.deepEqual(pickSchedule(beijing('2026-12-29T10:30:15')), {
    phase: 'peak', color: 'warn', countdown: '01:29:45', weekend: false, holiday: false,
  })
  // Ceiling to the next whole second prevents 00:00:00 while still peak.
  assert.equal(core.scheduleAt(beijing('2026-12-29T11:59:00')).countdown, '00:01:00')
  assert.equal(core.scheduleAt(beijing('2026-12-29T11:59:30')).countdown, '00:00:30')
  assert.equal(core.scheduleAt(beijing('2026-12-29T11:59:59')).countdown, '00:00:01')
  assert.equal(core.scheduleAt(beijing('2026-12-29T11:59:59.999')).countdown, '00:00:01')
  // At lunch, the applause countdown points to the 14:00 afternoon open.
  assert.deepEqual(pickSchedule(beijing('2026-12-29T12:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, nextPeakCountdown: '02:00:00', weekend: false, holiday: false,
  })
})

test('lunch, afternoon, and evening countdowns update to the second', () => {
  assert.equal(core.scheduleAt(beijing('2026-12-29T12:30:00')).nextPeakCountdown, '01:30:00')
  assert.equal(core.scheduleAt(beijing('2026-12-29T13:59:59')).nextPeakCountdown, '00:00:01')
  assert.deepEqual(pickSchedule(beijing('2026-12-29T14:00:00')), {
    phase: 'peak', color: 'warn', countdown: '04:00:00', weekend: false, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2026-12-29T14:30:30')).countdown, '03:29:30')
  assert.equal(core.scheduleAt(beijing('2026-12-29T17:59:30')).countdown, '00:00:30')
  assert.equal(core.scheduleAt(beijing('2026-12-29T17:59:59')).countdown, '00:00:01')
  // At 18:00 the next peak is 09:00 the following workday.
  assert.deepEqual(pickSchedule(beijing('2026-12-29T18:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, nextPeakCountdown: '15:00:00', weekend: false, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2026-12-29T22:18:37')).nextPeakCountdown, '10:41:23')
  assert.equal(core.scheduleAt(beijing('2026-12-29T08:59:59')).nextPeakCountdown, '00:00:01')
})

test('schedule uses Beijing time independent of the host timezone', () => {
  // 01:00 UTC is 09:00 in Beijing (Tuesday).
  assert.equal(core.scheduleAt(Date.parse('2026-12-29T01:00:00Z')).countdown, '03:00:00')
  // 04:00 UTC is 12:00 in Beijing; next open is 14:00.
  const lunch = core.scheduleAt(Date.parse('2026-12-29T04:00:00Z'))
  assert.equal(lunch.phase, 'idle')
  assert.equal(lunch.nextPeakCountdown, '02:00:00')
  // 20:00 UTC on Monday is already Tuesday 04:00 in Beijing.
  const crossDate = core.scheduleAt(Date.parse('2026-12-28T20:00:00Z'))
  assert.equal(crossDate.date, '2026-12-29')
  assert.equal(crossDate.phase, 'idle')
  assert.equal(crossDate.nextPeakCountdown, '05:00:00')
})

test('weekends are idle all day, including make-up work weekends', () => {
  assert.deepEqual(pickSchedule(beijing('2026-12-26T10:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, nextPeakCountdown: '47:00:00', weekend: true, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2026-12-27T15:00:00')).nextPeakCountdown, '18:00:00')
  // State Council make-up workdays that fall on weekends remain weekend/idle.
  assert.deepEqual(pickSchedule(beijing('2026-01-04T10:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, nextPeakCountdown: '23:00:00', weekend: true, holiday: false,
  })
  assert.deepEqual(pickSchedule(beijing('2027-02-14T10:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, nextPeakCountdown: '23:00:00', weekend: true, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2027-05-08T10:00:00')).nextPeakCountdown, '47:00:00')
})

test('2026 statutory holidays are idle and point to the next workday open', () => {
  const cases = [
    ['2026-01-01T10:00:00', '元旦'],
    ['2026-01-03T15:00:00', '元旦'],
    ['2026-02-15T10:00:00', '春节'],
    ['2026-02-23T15:00:00', '春节'],
    ['2026-04-04T10:00:00', '清明节'],
    ['2026-04-06T15:00:00', '清明节'],
    ['2026-05-01T10:00:00', '劳动节'],
    ['2026-05-05T15:00:00', '劳动节'],
    ['2026-06-19T10:00:00', '端午节'],
    ['2026-06-21T15:00:00', '端午节'],
    ['2026-09-25T10:00:00', '中秋节'],
    ['2026-09-27T15:00:00', '中秋节'],
    ['2026-10-01T10:00:00', '国庆节'],
    ['2026-10-07T15:00:00', '国庆节'],
  ]
  for (const [text] of cases) {
    const state = core.scheduleAt(beijing(text))
    assert.equal(state.phase, 'idle', text)
    assert.equal(state.holiday, true, text)
    assert.equal(state.color, 'success', text)
    assert.match(state.nextPeakCountdown, /^\d{2,}:\d{2}:\d{2}$/, text)
  }
  assert.equal(core.scheduleAt(beijing('2026-10-01T10:00:00')).nextPeakCountdown, '167:00:00')
  assert.equal(core.scheduleAt(beijing('2026-10-07T15:00:00')).nextPeakCountdown, '18:00:00')
  // The day after National Day is a normal Thursday peak window.
  const after = core.scheduleAt(beijing('2026-10-08T10:00:00'))
  assert.equal(after.phase, 'peak')
  assert.equal(after.holiday, false)
  assert.equal(after.countdown, '02:00:00')
})

test('2027 statutory holidays are idle and normal weekdays resume peaks', () => {
  const holidayCases = [
    '2027-01-01T10:00:00',
    '2027-01-03T15:00:00',
    '2027-02-05T10:00:00',
    '2027-02-13T15:00:00',
    '2027-04-05T10:00:00',
    '2027-05-04T15:00:00',
    '2027-06-09T10:00:00',
    '2027-09-15T15:00:00',
    '2027-10-01T10:00:00',
    '2027-10-07T15:00:00',
  ]
  for (const text of holidayCases) {
    const state = core.scheduleAt(beijing(text))
    assert.equal(state.phase, 'idle', text)
    assert.equal(state.holiday, true, text)
    assert.match(state.nextPeakCountdown, /^\d{2,}:\d{2}:\d{2}$/, text)
  }
  // Spring Festival 2027 ends Feb 13; Feb 14 is Sunday, so the next open is Feb 15 09:00.
  assert.equal(core.scheduleAt(beijing('2027-02-05T10:00:00')).nextPeakCountdown, '239:00:00')
  assert.equal(core.scheduleAt(beijing('2027-02-13T15:00:00')).nextPeakCountdown, '42:00:00')
  assert.deepEqual(pickSchedule(beijing('2027-01-04T09:00:00')), {
    phase: 'peak', color: 'warn', countdown: '03:00:00', weekend: false, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2027-02-15T10:00:00')).countdown, '02:00:00')
  assert.equal(core.scheduleAt(beijing('2027-10-08T10:00:00')).countdown, '02:00:00')
})

test('schedule rejects non-finite input', () => {
  assert.throws(() => core.scheduleAt(Number.NaN), TypeError)
  assert.throws(() => core.scheduleAt('not-a-date'), TypeError)
})

test('decimal parsing handles plain, scientific, and truncated values without float drift', () => {
  assert.equal(core.parseDecimal('12.345'), 1_234_500_000n)
  assert.equal(core.parseDecimal('0E-16'), 0n)
  assert.equal(core.parseDecimal('5.0000000000000000'), 500_000_000n)
  assert.equal(core.parseDecimal('1e1'), 1_000_000_000n)
  assert.equal(core.parseDecimal('1e-2'), 1_000_000n)
  assert.equal(core.parseDecimal('.5'), 50_000_000n)
  assert.equal(core.parseDecimal('-0.004'), -400_000n)
  assert.equal(core.parseDecimal('0.000000009'), 0n)
  assert.equal(core.parseDecimal('99999999999999999999.999999999999'), 9_999_999_999_999_999_999_999_999_999n)
  for (const bad of ['', 'abc', '1,000', '1e', '.', null, undefined, 12, '1e10000']) {
    assert.equal(core.parseDecimal(bad), null, String(bad))
  }
})

test('balance tiers use inclusive 10/5 boundaries with exact arithmetic', () => {
  const amount = text => core.parseDecimal(text)
  assert.equal(core.tierOf(amount('10')), 'success')
  assert.equal(core.tierOf(amount('10.00')), 'success')
  assert.equal(core.tierOf(amount('1234.56')), 'success')
  assert.equal(core.tierOf(amount('9.99999999')), 'warn')
  assert.equal(core.tierOf(amount('9.99')), 'warn')
  assert.equal(core.tierOf(amount('7.50')), 'warn')
  assert.equal(core.tierOf(amount('5')), 'warn')
  assert.equal(core.tierOf(amount('5.0000000000000000')), 'warn')
  assert.equal(core.tierOf(amount('4.99999999')), 'error')
  assert.equal(core.tierOf(amount('4.99')), 'error')
  assert.equal(core.tierOf(amount('0')), 'error')
  assert.equal(core.tierOf(amount('-1')), 'error')
})

test('amount formatting mirrors Platform truncation, sub-cent, grouping, and negatives', () => {
  const amount = text => core.parseDecimal(text)
  assert.equal(core.formatAmount(amount('0'), 'CNY'), '¥0.00')
  assert.equal(core.formatAmount(amount('0.009'), 'CNY'), '<¥0.01')
  assert.equal(core.formatAmount(amount('0.01'), 'CNY'), '¥0.01')
  assert.equal(core.formatAmount(amount('12.349'), 'CNY'), '¥12.34')
  assert.equal(core.formatAmount(amount('9.999'), 'CNY'), '¥9.99')
  assert.equal(core.formatAmount(amount('1234.567'), 'CNY'), '¥1,234.56')
  assert.equal(core.formatAmount(amount('12.34'), 'USD'), '$12.34')
  assert.equal(core.formatAmount(amount('-0.004'), 'CNY'), '-¥0.01')
  assert.equal(core.formatAmount(amount('-1.005'), 'CNY'), '-¥1.01')
})

test('summarizeBalance combines recharge and bonus wallets and prefers CNY', () => {
  const ready = {
    status: 'ready',
    value: [
      { currency: 'CNY', balance: '3.50' },
      { currency: 'CNY', balance: '1.25' },
      { currency: 'USD', balance: '5.00' },
    ],
    bonusWallets: [
      { currency: 'CNY', balance: '2.00' },
      { currency: 'USD', balance: '1.00' },
    ],
  }
  assert.deepEqual(core.summarizeBalance(ready), {
    status: 'ready',
    currency: 'CNY',
    micros: '675000000',
    text: '¥6.75',
    tier: 'warn',
  })

  const cnyHigh = {
    status: 'ready',
    value: [{ currency: 'CNY', balance: '20' }],
    bonusWallets: [{ currency: 'CNY', balance: '1' }],
  }
  assert.equal(core.summarizeBalance(cnyHigh).text, '¥21.00')
  assert.equal(core.summarizeBalance(cnyHigh).tier, 'success')

  const usdOnly = {
    status: 'ready',
    value: [{ currency: 'USD', balance: '12.34' }],
    bonusWallets: [],
  }
  assert.deepEqual(core.summarizeBalance(usdOnly), {
    status: 'ready',
    currency: 'USD',
    micros: '1234000000',
    text: '$12.34',
    tier: 'success',
  })
})

test('summarizeBalance does not manufacture credit for signed-out or failed reads', () => {
  assert.deepEqual(core.summarizeBalance(null), { status: 'signedOut' })
  assert.deepEqual(core.summarizeBalance(undefined), { status: 'signedOut' })
  assert.deepEqual(core.summarizeBalance({ status: 'failed' }), { status: 'error' })
  assert.deepEqual(core.summarizeBalance({}), { status: 'error' })
  assert.deepEqual(core.summarizeBalance({ status: 'ready', value: [], bonusWallets: [] }), {
    status: 'ready',
    currency: 'CNY',
    micros: '0',
    text: '¥0.00',
    tier: 'error',
  })
  const withBadRows = {
    status: 'ready',
    value: [{ currency: 'EUR', balance: '99' }, { currency: 'CNY', balance: 'bad' }, null],
    bonusWallets: [{ currency: 'CNY', balance: '2.50' }],
  }
  assert.deepEqual(core.summarizeBalance(withBadRows), {
    status: 'ready',
    currency: 'CNY',
    micros: '250000000',
    text: '¥2.50',
    tier: 'error',
  })
})
