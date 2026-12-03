import { describe, expect, it } from 'vitest';
import { formatCloseCountdown, formatDuration, formatOpenCountdown } from '../src/services/countdown';
import { escapeHtml, formatIndianNumber, formatRupees, formatSignedPct } from '../src/services/html';
import {
  allotmentAlert,
  closingUrgencyPing,
  dailyDigest,
  gmpDeltaText,
  gmpLeaderboard,
  ipoDetails,
  listingAlert,
  newIpoAlert,
  truncateMessage,
} from '../src/services/templates';
import { formatIstDate, formatIstTime, fromIst, istDateKey, istMinutesOfDay } from '../src/services/time';
import { makeIpo } from './fixtures/ipo';

const CLOSE = fromIst(2026, 12, 3, 17);

describe('IST helpers', () => {
  it('converts IST wall-clock to UTC and back', () => {
    expect(CLOSE.toISOString()).toBe('2026-12-03T11:30:00.000Z');
    expect(istDateKey(new Date('2026-12-03T19:00:00Z'))).toBe('2026-12-04'); // 00:30 IST next day
    expect(istMinutesOfDay(fromIst(2026, 12, 3, 9, 30))).toBe(570);
    expect(formatIstDate(CLOSE)).toBe('Thu, 3 Dec');
    expect(formatIstTime(CLOSE)).toBe('5:00 PM');
    expect(formatIstTime(fromIst(2026, 12, 3, 0, 5))).toBe('12:05 AM');
  });
});

describe('countdown', () => {
  it('formats days, hours and minutes, dropping leading zero units', () => {
    expect(formatDuration((24 + 6) * 3600_000 + 25 * 60_000)).toBe('1d 6h 25m');
    expect(formatDuration(2 * 3600_000 + 15 * 60_000)).toBe('2h 15m');
    expect(formatDuration(1 * 86400_000)).toBe('1d 0h 0m');
    expect(formatDuration(30_000)).toBe('1m'); // partial minutes round up
  });

  it('uses ⏳ normally and 🚨 within 6 hours of the 17:00 IST close', () => {
    expect(formatCloseCountdown(CLOSE, fromIst(2026, 12, 2, 10, 35))).toBe('⏳ Closes in: 1d 6h 25m');
    expect(formatCloseCountdown(CLOSE, fromIst(2026, 12, 3, 14, 45))).toBe('🚨 Closes in: 2h 15m');
    expect(formatCloseCountdown(CLOSE, fromIst(2026, 12, 3, 11, 0))).toBe('🚨 Closes in: 6h 0m');
    expect(formatCloseCountdown(CLOSE, fromIst(2026, 12, 3, 10, 59))).toBe('⏳ Closes in: 6h 1m');
  });

  it('handles the exact cut-off, past closes and unknown dates', () => {
    expect(formatCloseCountdown(CLOSE, CLOSE)).toBe('🔒 Closed');
    expect(formatCloseCountdown(CLOSE, fromIst(2026, 12, 4))).toBe('🔒 Closed');
    expect(formatCloseCountdown(null, CLOSE)).toBe('⏳ Close date: TBA');
    expect(formatOpenCountdown(fromIst(2026, 12, 8, 10), fromIst(2026, 12, 6, 10))).toBe('🗓 Opens in: 2d 0h 0m');
  });
});

describe('HTML escaping and number formatting', () => {
  it('escapes Telegram HTML special characters', () => {
    expect(escapeHtml('A&B <Ltd> "x"')).toBe('A&amp;B &lt;Ltd&gt; &quot;x&quot;');
    expect(escapeHtml(null)).toBe('');
  });

  it('formats with Indian digit grouping', () => {
    expect(formatIndianNumber(1234567.5)).toBe('12,34,567.5');
    expect(formatIndianNumber(999)).toBe('999');
    expect(formatRupees(14964, 0)).toBe('₹14,964');
    expect(formatRupees(null)).toBe('—');
    expect(formatSignedPct(-2.13)).toBe('-2.1%');
  });

  it('escapes dangerous company names in every template', () => {
    const ipo = makeIpo({ companyName: 'Evil <b>Corp</b> & Sons', registrarName: 'R&T <x>' });
    const now = fromIst(2026, 12, 3, 10);
    for (const text of [
      newIpoAlert({ ipo, highlight: true }, now),
      dailyDigest([{ ipo, highlight: false }], now, 'MORNING'),
      closingUrgencyPing({ ipo, highlight: false }, now),
      allotmentAlert({ ipo, highlight: false }),
      listingAlert({ ipo, highlight: false }),
      ipoDetails(ipo, now),
      gmpLeaderboard([{ ipo, highlight: false }]),
    ]) {
      expect(text).toContain('EVIL &lt;B&gt;CORP&lt;/B&gt; &amp; SONS');
      expect(text).not.toMatch(/<b>corp<\/b>/i);
    }
  });
});

describe('templates', () => {
  const now = fromIst(2026, 12, 2, 10, 35);

  it('new IPO alert: name headline, bold GMP and close date, band, lot, min retail, countdown', () => {
    const text = newIpoAlert({ ipo: makeIpo(), highlight: true }, now);
    for (const part of [
      '🔥 <b>DECCAN RUBBER</b>',
      '📈 <b>GMP ₹40 (23.3%)</b> · ₹3,480/lot',
      '💰 ₹163 – ₹172 · Lot 87 · Min ₹14,964',
      '🔚 <b>Closes Thu, 3 Dec, 5:00 PM</b>',
      '⏳ Closes in: 1d 6h 25m',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('Issue size');
    expect(text).not.toContain('₹125.16 Cr');
  });

  it('says "today" for the close date on closing day; details keep the issue size', () => {
    const closingDay = fromIst(2026, 12, 3, 10);
    expect(newIpoAlert({ ipo: makeIpo(), highlight: false }, closingDay)).toContain('🔚 <b>Closes today, 5:00 PM</b>');
    expect(ipoDetails(makeIpo(), closingDay)).toContain('Issue size: ₹125.16 Cr');
  });

  it('shows day-over-day GMP change in rupees and points', () => {
    expect(gmpDeltaText(makeIpo({ gmpDailyDelta: 15, priceBandMax: 470 }))).toBe('📈 +₹15 / +3.2% vs yesterday');
    expect(gmpDeltaText(makeIpo({ gmpDailyDelta: -10, priceBandMax: 476 }))).toBe('📉 -₹10 / -2.1% vs yesterday');
    expect(gmpDeltaText(makeIpo({ gmpDailyDelta: null }))).toBeNull();
  });

  it('digest groups open and upcoming IPOs', () => {
    const text = dailyDigest(
      [
        { ipo: makeIpo(), highlight: false },
        { ipo: makeIpo({ ipoId: 'u', companyName: 'Upco', status: 'UPCOMING', openDate: fromIst(2026, 12, 5, 10) }), highlight: true },
      ],
      now,
      'EVENING',
    );
    expect(text.indexOf('Open now')).toBeLessThan(text.indexOf('Upcoming'));
    expect(text).toContain('🔥 <b>UPCO</b>');
    expect(text).toContain('🔚 <b>Closes today, 5:00 PM</b>'.replace('today', 'Thu, 3 Dec'));
    expect(text).toContain('QIB 98.12x · NII 176.95x · Retail 88.40x');
  });

  it('urgency ping reminds about the 17:00 IST UPI cut-off', () => {
    const text = closingUrgencyPing({ ipo: makeIpo(), highlight: false }, fromIst(2026, 12, 3, 15));
    expect(text).toContain('🚨 Closes in: 2h 0m');
    expect(text).toContain('UPI mandate');
    expect(text).toContain('5:00 PM IST today');
  });

  it('listing alert compares listing gain with the final GMP', () => {
    const ipo = makeIpo({ status: 'LISTED', listingPrice: 220, actualListingGainPct: 27.91 });
    const text = listingAlert({ ipo, highlight: false });
    expect(text).toContain('+27.9%');
    expect(text).toContain('Beat GMP by 4.6 pts');
    expect(text).toContain('+₹4,176/lot');
  });

  it('allotment alert links the registrar', () => {
    expect(allotmentAlert({ ipo: makeIpo(), highlight: false })).toContain('href="https://ipostatus.kfintech.com/"');
  });

  it('truncates long messages on a line boundary', () => {
    const long = Array.from({ length: 400 }, (_, i) => `<b>line ${i}</b> ${'x'.repeat(10)}`).join('\n');
    const out = truncateMessage(long);
    expect(out.length).toBeLessThanOrEqual(4096);
    expect(out.endsWith('… (truncated)')).toBe(true);
    expect((out.match(/<b>/g) ?? []).length).toBe((out.match(/<\/b>/g) ?? []).length);
  });
});
