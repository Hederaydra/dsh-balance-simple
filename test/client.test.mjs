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
  return {
    phase: state.phase,
    color: state.color,
    countdown: state.countdown,
    weekend: state.weekend,
    holiday: state.holiday,
  }
}

test('client plugin exposes the DSH slot registration contract', () => {
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'remote', 'remote:account'])
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(core.BALANCE_REFRESH_MS, 60_000)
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
  assert.equal(renderTemplate(zh.countdown, { time: '02:15' }), '距空闲时间还有 02:15')
  assert.equal(
    renderTemplate(zh.aria, { balance: '¥28.75', schedule: '开演之刻已至' }),
    'DeepSeek 余额 ¥28.75，开演之刻已至。点击刷新余额。',
  )
  assert.equal(
    renderTemplate(zh.ariaStale, { balance: '¥28.75', schedule: '距空闲时间还有 00:01' }),
    'DeepSeek 余额 ¥28.75（上次刷新失败，点击重试），距空闲时间还有 00:01。',
  )
  assert.equal(renderTemplate(zh.updated, { time: '22:30:00' }), '余额已更新，时间 22:30:00')
  assert.equal(zh.idle, '开演之刻已至')

  const en = core.MESSAGES.en
  assert.equal(renderTemplate(en.countdown, { time: '00:01' }), 'Idle in 00:01')
  assert.equal(
    renderTemplate(en.aria, { balance: '$5.00', schedule: 'Idle time' }),
    'DeepSeek balance $5.00, Idle time. Click to refresh balance.',
  )
  assert.equal(renderTemplate(en.updated, { time: '09:05:07' }), 'Balance updated at 09:05:07')
})

test('clock formatting is zero-padded in local time', () => {
  const timestamp = new Date(2026, 0, 1, 9, 5, 7).getTime()
  assert.equal(core.formatClock(timestamp), '09:05:07')
})

test('morning peak counts down to 12:00 and flips to idle at 12:00', () => {
  assert.deepEqual(pickSchedule(beijing('2026-12-29T09:00:00')), {
    phase: 'peak', color: 'warn', countdown: '03:00', weekend: false, holiday: false,
  })
  assert.deepEqual(pickSchedule(beijing('2026-12-29T10:30:00')), {
    phase: 'peak', color: 'warn', countdown: '01:30', weekend: false, holiday: false,
  })
  // Ceiling to the next whole minute prevents a 00:00 display while still peak.
  assert.equal(core.scheduleAt(beijing('2026-12-29T11:59:00')).countdown, '00:01')
  assert.equal(core.scheduleAt(beijing('2026-12-29T11:59:30')).countdown, '00:01')
  assert.equal(core.scheduleAt(beijing('2026-12-29T11:59:59.999')).countdown, '00:01')
  assert.deepEqual(pickSchedule(beijing('2026-12-29T12:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, weekend: false, holiday: false,
  })
})

test('lunch break and evening are idle while afternoon peak counts down to 18:00', () => {
  assert.equal(core.scheduleAt(beijing('2026-12-29T13:59:59')).phase, 'idle')
  assert.deepEqual(pickSchedule(beijing('2026-12-29T14:00:00')), {
    phase: 'peak', color: 'warn', countdown: '04:00', weekend: false, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2026-12-29T14:30:30')).countdown, '03:30')
  assert.equal(core.scheduleAt(beijing('2026-12-29T17:59:30')).countdown, '00:01')
  assert.deepEqual(pickSchedule(beijing('2026-12-29T18:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, weekend: false, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2026-12-29T22:18:37')).phase, 'idle')
  assert.equal(core.scheduleAt(beijing('2026-12-29T08:59:59')).phase, 'idle')
})

test('schedule uses Beijing time independent of the host timezone', () => {
  // 01:00 UTC is 09:00 in Beijing (Tuesday).
  assert.equal(core.scheduleAt(Date.parse('2026-12-29T01:00:00Z')).countdown, '03:00')
  // 04:00 UTC is 12:00 in Beijing.
  assert.equal(core.scheduleAt(Date.parse('2026-12-29T04:00:00Z')).phase, 'idle')
  // 20:00 UTC on Monday is already Tuesday 04:00 in Beijing.
  const crossDate = core.scheduleAt(Date.parse('2026-12-28T20:00:00Z'))
  assert.equal(crossDate.date, '2026-12-29')
  assert.equal(crossDate.phase, 'idle')
})

test('weekends are idle all day, including make-up work weekends', () => {
  assert.deepEqual(pickSchedule(beijing('2026-12-26T10:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, weekend: true, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2026-12-27T15:00:00')).phase, 'idle')
  // State Council make-up workdays that fall on weekends remain weekend/idle.
  assert.deepEqual(pickSchedule(beijing('2026-01-04T10:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, weekend: true, holiday: false,
  })
  assert.deepEqual(pickSchedule(beijing('2027-02-14T10:00:00')), {
    phase: 'idle', color: 'success', countdown: undefined, weekend: true, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2027-05-08T10:00:00')).phase, 'idle')
})

test('2026 statutory holidays are idle all day', () => {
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
  }
  // The day after National Day is a normal Thursday peak window.
  const after = core.scheduleAt(beijing('2026-10-08T10:00:00'))
  assert.equal(after.phase, 'peak')
  assert.equal(after.holiday, false)
  assert.equal(after.countdown, '02:00')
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
  }
  assert.deepEqual(pickSchedule(beijing('2027-01-04T09:00:00')), {
    phase: 'peak', color: 'warn', countdown: '03:00', weekend: false, holiday: false,
  })
  assert.equal(core.scheduleAt(beijing('2027-02-15T10:00:00')).phase, 'peak')
  assert.equal(core.scheduleAt(beijing('2027-10-08T10:00:00')).countdown, '02:00')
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
