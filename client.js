/**
 * 余额插件简约版 — Client half.
 *
 * Registers a compact status pill in the Session header utilities seat:
 *   - DeepSeek account balance (recharge + bonus wallets, CNY preferred)
 *   - DeepSeek peak / idle countdown, or "开演之刻已至" while idle
 *
 * The module is a self-contained browser artifact (`window.__ModuleLoader__`)
 * with no third-party runtime dependencies. All date maths is fixed to
 * Asia/Shanghai (UTC+8, no DST) so the official Beijing-time windows hold in
 * every user timezone.
 */
window.__ModuleLoader__.load({
  id: 'dsh-balance-simple',
  factory(require) {
    const React = require('react');
    const { useEffect, useId, useRef, useState } = React;
    const h = React.createElement;

    /* ------------------------------------------------------------------ */
    /* Pricing schedule                                                    */
    /* ------------------------------------------------------------------ */

    const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
    const MINUTE_MS = 60 * 1000;
    const SECOND_MS = 1000;
    const DAY_MS = 24 * 60 * 60 * 1000;
    const BALANCE_REFRESH_MS = 60 * 1000;
    const TODAY_SPEND_URL = '/dsh-balance-simple/today-spend';
    const CLIENT_VERSION = '0.4.0-rc.2';

    /**
     * Official peak windows in Beijing local minutes since midnight:
     * 09:00–12:00 and 14:00–18:00, Monday–Friday excluding Chinese statutory
     * holidays. Everything else (lunch break, night, weekends, holidays) is idle.
     */
    const PEAK_WINDOWS = [
      { start: 9 * 60, end: 12 * 60 },
      { start: 14 * 60, end: 18 * 60 },
    ];

    /**
     * Chinese statutory holiday rest days published by the State Council.
     * 2026: 国办发明电〔2025〕7号 (2025-11-04)
     *   https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
     * 2027: 国办发明电〔2026〕10号 (2026-11-05)
     *   https://www.gov.cn/zhengce/content/202611/content_7085101.htm
     *
     * Official DeepSeek wording treats all Saturday/Sunday days as idle even
     * when the State Council schedules make-up work on a weekend, so no
     * "make-up workday" exceptions are needed here.
     */
    const HOLIDAY_RANGES = [
      // 2026
      ['2026-01-01', '2026-01-03', '元旦'],
      ['2026-02-15', '2026-02-23', '春节'],
      ['2026-04-04', '2026-04-06', '清明节'],
      ['2026-05-01', '2026-05-05', '劳动节'],
      ['2026-06-19', '2026-06-21', '端午节'],
      ['2026-09-25', '2026-09-27', '中秋节'],
      ['2026-10-01', '2026-10-07', '国庆节'],
      // 2027
      ['2027-01-01', '2027-01-03', '元旦'],
      ['2027-02-05', '2027-02-13', '春节'],
      ['2027-04-03', '2027-04-05', '清明节'],
      ['2027-05-01', '2027-05-05', '劳动节'],
      ['2027-06-09', '2027-06-09', '端午节'],
      ['2027-09-15', '2027-09-15', '中秋节'],
      ['2027-10-01', '2027-10-07', '国庆节'],
    ];

    const HOLIDAYS = new Set();
    for (const [start, end] of HOLIDAY_RANGES) {
      const startParts = start.split('-').map(Number);
      const endParts = end.split('-').map(Number);
      const cursor = new Date(Date.UTC(startParts[0], startParts[1] - 1, startParts[2]));
      const last = Date.UTC(endParts[0], endParts[1] - 1, endParts[2]);
      while (cursor.getTime() <= last) {
        HOLIDAYS.add(cursor.toISOString().slice(0, 10));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
    }

    const pad2 = value => String(value).padStart(2, '0');

    /**
     * Format a non-negative second count as HH:MM:SS. Hours are not wrapped at
     * 24 and may grow to three or more digits across long weekends/holidays.
     *
     * @param {number} totalSeconds
     * @returns {string}
     */
    function formatDuration(totalSeconds) {
      const seconds = Math.max(0, Math.trunc(totalSeconds));
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const remainder = seconds % 60;
      return `${String(hours).padStart(2, '0')}:${pad2(minutes)}:${pad2(remainder)}`;
    }

    function isPeakDay(year, month, day, weekday) {
      if (weekday === 0 || weekday === 6) return false;
      return !HOLIDAYS.has(`${year}-${pad2(month)}-${pad2(day)}`);
    }

    /**
     * Compute the Display state for a timestamp.
     *
     * @param {number|Date} input - epoch milliseconds or a Date.
     * @returns {{
     *   phase: 'peak'|'idle',
     *   color: 'success'|'warn',
     *   date: string,
     *   weekday: number,
     *   year: number,
     *   month: number,
     *   day: number,
     *   weekend: boolean,
     *   holiday: boolean,
     *   countdown?: string,
     *   remainingSeconds?: number,
     *   nextPeakCountdown?: string|null,
     *   nextPeakRemainingSeconds?: number|null
     * }}
     */
    function scheduleAt(input) {
      const ms = input instanceof Date ? input.getTime() : Number(input);
      if (!Number.isFinite(ms)) throw new TypeError('scheduleAt expects a finite timestamp or Date');

      // Shift to Beijing wall time, then read with UTC getters: UTC+8 has no DST.
      const shifted = new Date(ms + BEIJING_OFFSET_MS);
      const year = shifted.getUTCFullYear();
      const month = shifted.getUTCMonth() + 1;
      const day = shifted.getUTCDate();
      const weekday = shifted.getUTCDay();
      const minutesOfDay = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
      const date = `${year}-${pad2(month)}-${pad2(day)}`;
      const weekend = weekday === 0 || weekday === 6;
      const holiday = HOLIDAYS.has(date);
      const base = { date, weekday, year, month, day, weekend, holiday };
      // Beijing midnight in real epoch milliseconds.
      const beijingDayStartUtc = Date.UTC(year, month - 1, day) - BEIJING_OFFSET_MS;

      if (!weekend && !holiday) {
        for (const window of PEAK_WINDOWS) {
          if (minutesOfDay >= window.start && minutesOfDay < window.end) {
            const idleStartUtc = beijingDayStartUtc + window.end * MINUTE_MS;
            const remainingMs = Math.max(0, idleStartUtc - ms);
            // Ceiling keeps the badge from reading 00:00:00 during the last
            // partial second of a peak window; 12:00 / 18:00 then flips to idle.
            const remainingSeconds = Math.max(1, Math.ceil(remainingMs / SECOND_MS));
            return {
              ...base,
              phase: 'peak',
              color: 'warn',
              countdown: formatDuration(remainingSeconds),
              remainingSeconds,
            };
          }
        }
      }

      // Idle: find the next peak-window opening. Lunch break points to 14:00
      // today; nights, weekends and holidays roll forward to 09:00 on the next
      // non-holiday weekday. Scanning uses the same Beijing-time rules and
      // holiday table as the current-phase check above.
      let nextPeakRemainingSeconds = null;
      for (let offset = 0; offset < 400; offset += 1) {
        const candidateDayStartUtc = beijingDayStartUtc + offset * DAY_MS;
        const candidate = new Date(candidateDayStartUtc + BEIJING_OFFSET_MS);
        const candidateYear = candidate.getUTCFullYear();
        const candidateMonth = candidate.getUTCMonth() + 1;
        const candidateDay = candidate.getUTCDate();
        if (!isPeakDay(candidateYear, candidateMonth, candidateDay, candidate.getUTCDay())) continue;
        for (const window of PEAK_WINDOWS) {
          const peakStartUtc = candidateDayStartUtc + window.start * MINUTE_MS;
          if (peakStartUtc <= ms) continue;
          nextPeakRemainingSeconds = Math.max(1, Math.ceil((peakStartUtc - ms) / SECOND_MS));
          return {
            ...base,
            phase: 'idle',
            color: 'success',
            nextPeakCountdown: formatDuration(nextPeakRemainingSeconds),
            nextPeakRemainingSeconds,
          };
        }
      }
      return {
        ...base,
        phase: 'idle',
        color: 'success',
        nextPeakCountdown: null,
        nextPeakRemainingSeconds,
      };
    }

    /* ------------------------------------------------------------------ */
    /* Balance arithmetic                                                  */
    /* ------------------------------------------------------------------ */

    // Fixed-point micro-units: 1 unit = 10^-8 of the wallet's currency.
    // 8 fractional digits preserve threshold comparisons without float errors;
    // 1 cent = 10^6 micro-units.
    const SCALE = 8;
    const SCALE_UNIT = 10n ** BigInt(SCALE);
    const MICRO_PER_CENT = 10n ** BigInt(SCALE - 2);
    const GREEN_FROM = 10n * SCALE_UNIT;
    const YELLOW_FROM = 5n * SCALE_UNIT;
    const DECIMAL_PATTERN = /^(-)?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

    /**
     * Parse a validated Platform decimal string (including scientific notation
     * such as `0E-16`) into fixed-point micro-units as BigInt. Values beyond
     * 8 decimal places truncate toward zero; malformed or absurdly large
     * inputs return null.
     *
     * @param {unknown} input
     * @returns {bigint|null}
     */
    function parseDecimal(input) {
      if (typeof input !== 'string' || input.length === 0 || input.length > 200) return null;
      const match = DECIMAL_PATTERN.exec(input.trim());
      if (match === null) return null;

      const negative = match[1] === '-';
      const integerPart = match[2] ?? '0';
      const fractionPart = match[3] ?? match[4] ?? '';
      const exponentText = match[5];
      const exponent = (exponentText === undefined ? 0 : Number(exponentText)) - fractionPart.length + SCALE;
      if (!Number.isFinite(exponent) || Math.abs(exponent) > 1000) return null;

      let digits = `${integerPart}${fractionPart}`.replace(/^0+(?=\d)/, '');
      if (digits.length === 0) digits = '0';
      let scaled;
      if (exponent >= 0) {
        scaled = BigInt(digits) * 10n ** BigInt(exponent);
      } else {
        scaled = BigInt(digits) / 10n ** BigInt(-exponent);
      }
      return negative ? -scaled : scaled;
    }

    function groupThousands(integerText) {
      return integerText.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    function formatCents(cents) {
      const integerPart = cents / 100n;
      const fractionPart = cents % 100n;
      return `${groupThousands(integerPart.toString())}.${pad2(fractionPart.toString())}`;
    }

    /**
     * Format fixed-point micro-units like the Platform Web balance card:
     * positive amounts truncate to cents, positive sub-cent values show
     * `<¥0.01`, and negative amounts round with a minimum displayed magnitude
     * of 0.01.
     *
     * @param {bigint} micros
     * @param {'CNY'|'USD'|string} currency
     * @returns {string}
     */
    function formatAmount(micros, currency) {
      const symbol = currency === 'USD' ? '$' : '¥';
      if (micros === 0n) return `${symbol}0.00`;
      if (micros < 0n) {
        const absolute = -micros;
        // Round half away from zero to cents, never displaying less than 0.01.
        const roundedCents = (absolute + MICRO_PER_CENT / 2n) / MICRO_PER_CENT;
        const cents = roundedCents < 1n ? 1n : roundedCents;
        return `-${symbol}${formatCents(cents)}`;
      }
      if (micros < MICRO_PER_CENT) return `<${symbol}0.01`;
      return `${symbol}${formatCents(micros / MICRO_PER_CENT)}`;
    }

    /**
     * Map an exact balance to the requested display tier.
     * ≥ 10 → green/success, ≥ 5 and < 10 → yellow/warn, < 5 → red/error.
     *
     * @param {bigint} micros
     * @returns {'success'|'warn'|'error'}
     */
    function tierOf(micros) {
      if (micros >= GREEN_FROM) return 'success';
      if (micros >= YELLOW_FROM) return 'warn';
      return 'error';
    }

    /**
     * Normalize the account Remote's balance result into pill state.
     *
     * @param {unknown} balance - raw `getBalance` value.
     * @returns {{
     *   status: 'ready'|'signedOut'|'error',
     *   currency?: 'CNY'|'USD',
     *   micros?: string,
     *   text?: string,
     *   tier?: 'success'|'warn'|'error'
     * }}
     */
    function summarizeBalance(balance) {
      if (balance === null || balance === undefined) return { status: 'signedOut' };
      if (typeof balance !== 'object' || balance.status !== 'ready') return { status: 'error' };

      const rechargeWallets = Array.isArray(balance.value) ? balance.value : [];
      const bonusWallets = Array.isArray(balance.bonusWallets) ? balance.bonusWallets : [];
      const candidates = [];
      for (const wallet of [...rechargeWallets, ...bonusWallets]) {
        if (wallet === null || typeof wallet !== 'object') continue;
        if (wallet.currency !== 'CNY' && wallet.currency !== 'USD') continue;
        const micros = parseDecimal(wallet.balance);
        if (micros === null) continue;
        candidates.push({ currency: wallet.currency, micros });
      }

      // Recharge and bonus wallets in one currency are both spendable credit.
      // CNY is preferred when an account holds multiple currencies.
      const currency = candidates.some(wallet => wallet.currency === 'CNY')
        ? 'CNY'
        : (candidates[0]?.currency ?? 'CNY');
      let total = 0n;
      for (const wallet of candidates) {
        if (wallet.currency === currency) total += wallet.micros;
      }

      return {
        status: 'ready',
        currency,
        micros: total.toString(),
        text: formatAmount(total, currency),
        tier: tierOf(total),
      };
    }

    /**
     * Normalize the Host's sanitized today-spend route payload. Amounts arrive
     * as per-currency numbers and are kept as fixed-point micro-unit strings.
     *
     * @param {unknown} payload
     * @returns {{ status: 'ready', today: Record<string, string> } | { status: 'unavailable' }}
     */
    function summarizeTodaySpend(payload) {
      if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
        return { status: 'unavailable' };
      }
      if (payload.today === null || typeof payload.today !== 'object') {
        return { status: 'unavailable' };
      }
      const today = {};
      for (const currency of ['CNY', 'USD']) {
        if (payload.today[currency] === undefined || payload.today[currency] === null) continue;
        const micros = parseDecimal(String(payload.today[currency]));
        if (micros !== null) today[currency] = micros.toString();
      }
      if (Object.keys(today).length === 0) return { status: 'unavailable' };
      return { status: 'ready', today };
    }

    /**
     * Format today's spend in the same currency as the displayed balance.
     * A currency row absent from a successful response means zero spend in it.
     *
     * @param {{ status: string, today?: Record<string, string> }} spend
     * @param {'CNY'|'USD'|string} currency
     * @returns {string}
     */
    function todaySpendText(spend, currency) {
      if (!spend || spend.status !== 'ready' || !spend.today) return '--';
      const stored = spend.today[currency];
      const micros = stored === undefined ? 0n : BigInt(stored);
      return formatAmount(micros, currency);
    }

    /* ------------------------------------------------------------------ */
    /* UI                                                                  */
    /* ------------------------------------------------------------------ */

    const MESSAGES = {
      zh: {
        title: '余额插件简约版',
        balance: '余额',
        loading: '读取中…',
        signedOut: '未登录',
        unavailable: '读取失败',
        idle: '开演之刻已至，此处应有 {applause} 的掌声',
        countdown: '距开演之刻还有 {time}',
        spendLabel: '今日用额',
        refreshTitle: '点击刷新余额 · 每 60 秒自动刷新',
        spendHint: '今日用额来自 DeepSeek 平台按北京时间统计的官方当日消费，并随余额一起刷新。',
        spendStaleHint: '今日用额刷新失败，当前显示上次成功读取的数值。',
        scheduleHint: '高峰：北京时间周一至周五（不含法定节假日）09:00–12:00、14:00–18:00；其余时间均为空闲时段。',
        idleHint: '“开演之刻已至”表示当前处于空闲（半价）时段；掌声倒计时表示距离下一次高峰时段还有多久。',
        timerHint: '倒计时按秒在本地更新，不发起模型请求、不增加 Token 支出；余额仍每 60 秒刷新一次。',
        holidayHint: '内置 2026–2027 年节假日表；表外年份仅按星期判断。',
        staleHint: '上次刷新失败，当前显示上次读取的余额；点击可重试。',
        refreshing: '正在刷新余额…',
        updated: '余额已更新，时间 {time}',
        refreshFailed: '余额刷新失败，保留上次结果；点击可重试。',
        aria: 'DeepSeek 余额 {balance}，今日用额 {spend}，{schedule}。点击刷新余额。',
        ariaStale: 'DeepSeek 余额 {balance}（上次刷新失败，点击重试），今日用额 {spend}，{schedule}。',
      },
      en: {
        title: 'Balance plugin lite',
        balance: 'Balance',
        loading: 'Loading…',
        signedOut: 'Signed out',
        unavailable: 'Unavailable',
        idle: 'Curtain up — applause in {applause}',
        countdown: 'Curtain up in {time}',
        spendLabel: "Today's spend",
        refreshTitle: 'Click to refresh · auto-refreshes every 60 seconds',
        spendHint: "Today's spend is the official DeepSeek Platform daily total in Beijing time and refreshes with the balance.",
        spendStaleHint: "Today's spend refresh failed; showing the last successful amount.",
        scheduleHint: 'Peak: Mon–Fri (excluding Chinese statutory holidays), 09:00–12:00 and 14:00–18:00 Beijing time. All other times are idle.',
        idleHint: 'Curtain up means the current half-price idle window is active; the applause countdown shows the time until the next peak window.',
        timerHint: 'Countdowns update locally every second with no model requests or extra token spend; the balance still refreshes every 60 seconds.',
        holidayHint: 'Includes the 2026–2027 holiday table; other years use weekdays only.',
        staleHint: 'The last refresh failed; showing the most recent balance. Click to retry.',
        refreshing: 'Refreshing balance…',
        updated: 'Balance updated at {time}',
        refreshFailed: 'Balance refresh failed; keeping the last result. Click to retry.',
        aria: "DeepSeek balance {balance}, today's spend {spend}, {schedule}. Click to refresh balance.",
        ariaStale: "DeepSeek balance {balance} (last refresh failed; click to retry), today's spend {spend}, {schedule}.",
      },
    };

    const CSS = `
.dsh-balance-lite-root {
  position: relative;
  display: inline-flex;
  align-items: center;
  -webkit-app-region: no-drag;
}
.dsh-balance-lite {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  box-sizing: border-box;
  height: 28px;
  max-width: 100%;
  margin: 0;
  padding: 0 11px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dsh-balance-lite:hover {
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-border-l2);
}
.dsh-balance-lite:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.dsh-balance-lite__item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.dsh-balance-lite__label {
  color: var(--dsw-alias-label-secondary);
}
.dsh-balance-lite__amount {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.dsh-balance-lite__spend {
  color: var(--dsw-alias-label-secondary);
}
.dsh-balance-lite__spend-amount {
  color: var(--dsw-alias-label-primary);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.dsh-balance-lite__dot {
  flex: none;
  width: 3px;
  height: 12px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l2);
}
.dsh-balance-lite__schedule {
  font-variant-numeric: tabular-nums;
}
.dsh-balance-lite__tone--success { color: var(--dsw-alias-state-success-primary); }
.dsh-balance-lite__tone--warn { color: var(--dsw-alias-state-warn-primary); }
.dsh-balance-lite__tone--error { color: var(--dsw-alias-state-error-primary); }
.dsh-balance-lite__tone--neutral { color: var(--dsw-alias-label-secondary); }
@supports (color: color-mix(in srgb, red, blue)) {
  /* 60% semantic color + 40% primary text keeps the requested hue and clears
     WCAG AA (>= 4.5:1 at 12px) against the pill on both light and dark themes. */
  .dsh-balance-lite__tone--success {
    color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 60%, var(--dsw-alias-label-primary));
  }
  .dsh-balance-lite__tone--warn {
    color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 60%, var(--dsw-alias-label-primary));
  }
  .dsh-balance-lite__tone--error {
    color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 60%, var(--dsw-alias-label-primary));
  }
}
.dsh-balance-lite__stale {
  margin-left: -2px;
  font-weight: 700;
}
.dsh-balance-lite[aria-busy='true'] .dsh-balance-lite__amount,
.dsh-balance-lite[aria-busy='true'] .dsh-balance-lite__spend-amount {
  opacity: 0.72;
}
.dsh-balance-lite[aria-busy='true'] .dsh-balance-lite__dot {
  animation: dsh-balance-lite-pulse 700ms ease-in-out infinite alternate;
}
.dsh-balance-lite__tooltip {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 80;
  display: flex;
  flex-direction: column;
  gap: 4px;
  box-sizing: border-box;
  width: max-content;
  max-width: min(340px, calc(100vw - 32px));
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-tooltip-bg);
  box-shadow: 0 6px 18px var(--dsw-alias-bg-mask-2);
  color: var(--dsw-alias-tooltip-label);
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  text-align: left;
  white-space: normal;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(-2px);
  transition: opacity 120ms ease, transform 120ms ease, visibility 120ms ease;
}
.dsh-balance-lite-root:hover .dsh-balance-lite__tooltip,
.dsh-balance-lite-root:focus-within .dsh-balance-lite__tooltip {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
}
.dsh-balance-lite__tooltip-lead {
  font-weight: 600;
}
.dsh-balance-lite__tooltip-action {
  font-weight: 600;
}
.dsh-balance-lite__tooltip-muted {
  opacity: 0.82;
}
.dsh-balance-lite__tooltip-warn {
  color: var(--dsw-alias-state-warn-secondary);
  font-weight: 600;
}
.dsh-balance-lite__live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@keyframes dsh-balance-lite-pulse {
  from { opacity: 0.35; transform: scaleY(0.65); }
  to { opacity: 1; transform: scaleY(1); }
}
@container (max-width: 720px) {
  .dsh-balance-lite__balance-label { display: none; }
}
@container (max-width: 520px) {
  .dsh-balance-lite {
    gap: 5px;
    padding: 0 8px;
    font-size: 11px;
  }
  .dsh-balance-lite__dot { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-balance-lite,
  .dsh-balance-lite__tooltip { transition: none; }
  .dsh-balance-lite[aria-busy='true'] .dsh-balance-lite__dot { animation: none; }
}
`;

    function formatClock(timestamp) {
      const date = new Date(timestamp);
      return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
    }

    /**
     * Build the balance reader that talks to DSH's generated `account` Remote.
     * No token reaches the Client: the Host account service attaches credentials.
     *
     * @param {object} ctx - Client plugin context.
     * @returns {() => Promise<object>}
     */
    function makeBalanceReader(ctx) {
      return async function readBalance() {
        const remote = ctx.remote;
        const account = remote && remote.account;
        if (!account || typeof account.getBalance !== 'function') return { status: 'unavailable' };

        let locale = 'zh';
        try {
          const localeSnapshot = ctx.locale.getSnapshot();
          if (localeSnapshot && typeof localeSnapshot.active === 'string' && localeSnapshot.active.length > 0) {
            locale = localeSnapshot.active;
          }
        } catch { /* keep zh */ }

        let result;
        try {
          result = await account.getBalance({
            version: CLIENT_VERSION,
            locale,
            timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
          });
        } catch (error) {
          console.error('[dsh-balance-simple] balance request failed', error && error.message ? error.message : String(error));
          return { status: 'error' };
        }
        if (!result || result.ok !== true) {
          console.error('[dsh-balance-simple] balance request rejected', result && result.error ? (result.error.code || result.error.message || 'unknown') : 'unknown');
          return { status: 'error' };
        }
        return summarizeBalance(result.value);
      };
    }

    /**
     * Read the Host's sanitized official daily-spend route. The route is
     * same-origin and authenticated by the existing DSH browser session; no
     * account token is ever exposed to Client code.
     *
     * @returns {() => Promise<object>}
     */
    function makeTodaySpendReader() {
      return async function readTodaySpend() {
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
          return { status: 'unavailable' };
        }
        let response;
        try {
          response = await window.fetch(TODAY_SPEND_URL, {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          });
        } catch (error) {
          console.error('[dsh-balance-simple] today-spend request failed', error && error.message ? error.message : String(error));
          return { status: 'unavailable' };
        }
        if (!response || !response.ok) {
          console.error('[dsh-balance-simple] today-spend request rejected', response ? `HTTP ${response.status}` : 'unknown');
          return { status: 'unavailable' };
        }
        let payload;
        try {
          payload = await response.json();
        } catch {
          return { status: 'unavailable' };
        }
        return summarizeTodaySpend(payload);
      };
    }

    /**
     * Compact Session-header pill. Timers, listeners, and the in-flight request
     * counter belong to this mounted component and are cleaned up on unmount.
     */
    function BalancePill({ t, readBalance, readTodaySpend }) {
      const tooltipId = `dsh-balance-lite-tip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
      const [now, setNow] = useState(() => Date.now());
      const [balance, setBalance] = useState({ status: 'loading' });
      const [spend, setSpend] = useState({ status: 'loading' });
      const [refreshing, setRefreshing] = useState(false);
      const [stale, setStale] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const mounted = useRef(true);
      const requestId = useRef(0);
      const retryTimer = useRef(null);
      const latestBalance = useRef({ status: 'loading' });
      const latestSpend = useRef({ status: 'loading' });

      const refreshTodaySpend = async (id) => {
        let next;
        try {
          next = await readTodaySpend();
        } catch {
          next = { status: 'unavailable' };
        }
        if (!mounted.current || id !== requestId.current) return;
        if (next.status !== 'ready' && latestSpend.current.status === 'ready') {
          // Keep the last amount when only the daily-spend route fails.
          const staleNext = { ...latestSpend.current, stale: true };
          latestSpend.current = staleNext;
          setSpend(staleNext);
          return;
        }
        latestSpend.current = next;
        setSpend(next);
      };

      const refresh = async (retryOnceIfUnavailable) => {
        const id = ++requestId.current;
        setRefreshing(true);
        setFeedback({ kind: 'refreshing', at: Date.now() });
        void refreshTodaySpend(id);
        let next;
        try {
          next = await readBalance();
        } catch {
          next = { status: 'error' };
        }
        if (!mounted.current || id !== requestId.current) return;
        setRefreshing(false);

        if (retryOnceIfUnavailable && next.status === 'unavailable') {
          // The account Remote may mount a beat after this plugin on a cold page.
          setFeedback(null);
          retryTimer.current = setTimeout(() => { void refresh(false); }, 2000);
          return;
        }
        if ((next.status === 'error' || next.status === 'unavailable') && latestBalance.current.status === 'ready') {
          // Keep the last known balance on a failed refresh and mark it stale.
          setStale(true);
          setFeedback({ kind: 'failed', at: Date.now() });
          return;
        }
        latestBalance.current = next;
        setBalance(next);
        setStale(false);
        if (next.status === 'ready') {
          setFeedback({ kind: 'updated', at: Date.now() });
        } else if (next.status === 'error' || next.status === 'unavailable') {
          setFeedback({ kind: 'failed', at: Date.now() });
        } else {
          setFeedback(null);
        }
      };

      useEffect(() => {
        mounted.current = true;
        void refresh(true);
        const tickTimer = setInterval(() => setNow(Date.now()), 1000);
        const pollTimer = setInterval(() => { void refresh(false); }, BALANCE_REFRESH_MS);
        const onFocus = () => {
          setNow(Date.now());
          void refresh(false);
        };
        const onVisibility = () => {
          if (document.visibilityState === 'visible') {
            setNow(Date.now());
            void refresh(false);
          }
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          mounted.current = false;
          requestId.current += 1;
          if (retryTimer.current !== null) {
            clearTimeout(retryTimer.current);
            retryTimer.current = null;
          }
          clearInterval(tickTimer);
          clearInterval(pollTimer);
          window.removeEventListener('focus', onFocus);
          document.removeEventListener('visibilitychange', onVisibility);
        };
      }, []);

      const schedule = scheduleAt(now);
      const scheduleText = schedule.phase === 'idle'
        ? t('idle', { applause: schedule.nextPeakCountdown ?? '--:--:--' })
        : t('countdown', { time: schedule.countdown });
      const scheduleTone = schedule.phase === 'idle' ? 'success' : 'warn';

      let balanceText = t('loading');
      let balanceTone = 'neutral';
      let balanceTier = 'pending';
      if (balance.status === 'ready') {
        balanceText = balance.text;
        balanceTier = balance.tier;
        balanceTone = balance.tier;
      } else if (balance.status === 'signedOut') {
        balanceText = t('signedOut');
      } else if (balance.status === 'error' || balance.status === 'unavailable') {
        balanceText = t('unavailable');
      }
      const spendCurrency = balance.status === 'ready' ? balance.currency : 'CNY';
      const spendText = todaySpendText(spend, spendCurrency);
      const spendStale = spend.status === 'ready' && spend.stale === true;

      const busy = refreshing || balance.status === 'loading';
      let liveText = '';
      if (feedback !== null) {
        if (feedback.kind === 'refreshing') liveText = t('refreshing');
        else if (feedback.kind === 'updated') liveText = t('updated', { time: formatClock(feedback.at) });
        else if (feedback.kind === 'failed') liveText = stale ? t('refreshFailed') : t('unavailable');
      }
      const titleLines = [t('refreshTitle'), t('spendHint'), t('scheduleHint'), t('timerHint'), t('holidayHint')];
      if (stale) titleLines.push(t('staleHint'));
      if (spendStale) titleLines.push(t('spendStaleHint'));

      return h(
        'div',
        { className: 'dsh-balance-lite-root' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-balance-lite',
            title: titleLines.join('\n'),
            'aria-label': t(stale ? 'ariaStale' : 'aria', {
              balance: balanceText,
              spend: spendText,
              schedule: scheduleText,
            }),
            'aria-describedby': tooltipId,
            'aria-busy': busy ? 'true' : undefined,
            'data-dsh-balance-lite': '',
            'data-phase': schedule.phase,
            'data-balance-status': balance.status,
            'data-balance-tier': balanceTier,
            'data-balance-currency': balance.status === 'ready' ? balance.currency : undefined,
            'data-balance-stale': stale ? 'true' : undefined,
            'data-spend-status': spend.status,
            'data-spend-currency': spend.status === 'ready' ? spendCurrency : undefined,
            'data-spend-stale': spendStale ? 'true' : undefined,
            onClick: () => { void refresh(false); },
          },
          h(
            'span',
            { className: 'dsh-balance-lite__item' },
            h('span', { className: 'dsh-balance-lite__label dsh-balance-lite__balance-label' }, t('balance')),
            h(
              'span',
              { className: `dsh-balance-lite__amount dsh-balance-lite__tone--${balanceTone}` },
              balanceText,
            ),
            stale
              ? h('span', {
                className: 'dsh-balance-lite__stale dsh-balance-lite__tone--error',
                title: t('staleHint'),
                'aria-hidden': true,
              }, '!')
              : null,
          ),
          h('span', { className: 'dsh-balance-lite__dot', 'aria-hidden': true }),
          h(
            'span',
            { className: 'dsh-balance-lite__item dsh-balance-lite__spend' },
            h('span', { className: 'dsh-balance-lite__label dsh-balance-lite__spend-label' }, t('spendLabel')),
            h('span', { className: 'dsh-balance-lite__spend-amount' }, spendText),
            spendStale
              ? h('span', {
                className: 'dsh-balance-lite__stale dsh-balance-lite__tone--error',
                title: t('spendStaleHint'),
                'aria-hidden': true,
              }, '!')
              : null,
          ),
          h('span', { className: 'dsh-balance-lite__dot', 'aria-hidden': true }),
          h(
            'span',
            {
              className: `dsh-balance-lite__item dsh-balance-lite__schedule dsh-balance-lite__tone--${scheduleTone}`,
            },
            scheduleText,
          ),
        ),
        h(
          'div',
          { id: tooltipId, role: 'tooltip', className: 'dsh-balance-lite__tooltip' },
          h('div', { className: 'dsh-balance-lite__tooltip-lead' }, `${t('balance')} ${balanceText} · ${t('spendLabel')} ${spendText} · ${scheduleText}`),
          h('div', { className: 'dsh-balance-lite__tooltip-action' }, t('refreshTitle')),
          h('div', null, t('idleHint')),
          h('div', null, t('spendHint')),
          h('div', null, t('scheduleHint')),
          h('div', { className: 'dsh-balance-lite__tooltip-muted' }, t('timerHint')),
          h('div', { className: 'dsh-balance-lite__tooltip-muted' }, t('holidayHint')),
          stale ? h('div', { className: 'dsh-balance-lite__tooltip-warn' }, t('staleHint')) : null,
          spendStale ? h('div', { className: 'dsh-balance-lite__tooltip-warn' }, t('spendStaleHint')) : null,
        ),
        h('span', {
          className: 'dsh-balance-lite__live',
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
        }, liveText),
      );
    }

    /**
     * Register locale dictionaries, a scoped stylesheet, and the header utility.
     * All three contributions unwind through ctx.effect / ctx.slots.inject when
     * this plugin or its owning slot is unloaded.
     */
    function apply(ctx) {
      ctx.effect(() => {
        const styleElement = document.createElement('style');
        styleElement.setAttribute('data-dsh-balance-simple', '');
        styleElement.textContent = CSS;
        document.head.append(styleElement);
        return () => { styleElement.remove(); };
      }, 'dsh-balance-simple: styles');

      ctx.effect(() => ctx.locale.register('balanceLite', {
        zh: MESSAGES.zh,
        en: MESSAGES.en,
      }), 'dsh-balance-simple: dictionaries');

      const t = ctx.locale.bind('balanceLite');
      const readBalance = makeBalanceReader(ctx);
      const readTodaySpend = makeTodaySpendReader();
      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
        name: 'conversation.session.header.utilities',
        id: 'dsh-balance-simple',
        order: 10,
        label: () => t('title'),
      }, () => h(BalancePill, { t, readBalance, readTodaySpend })));
    }

    return {
      // `remote` and its `remote:account` namespace are hard dependencies: DSH
      // only exposes injected Client services on `ctx`.
      inject: ['slots', 'locale', 'remote', 'remote:account'],
      apply,
      _internals: {
        BALANCE_REFRESH_MS,
        HOLIDAYS,
        HOLIDAY_RANGES,
        MESSAGES,
        PEAK_WINDOWS,
        formatAmount,
        formatClock,
        formatDuration,
        makeBalanceReader,
        makeTodaySpendReader,
        parseDecimal,
        scheduleAt,
        summarizeBalance,
        summarizeTodaySpend,
        tierOf,
        todaySpendText,
      },
    };
  },
});
