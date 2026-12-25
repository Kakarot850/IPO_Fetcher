import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  extractNextRedirect,
  gmpFromPct,
  parseDetailPage,
  parseGmpTable,
  parseNameCell,
  parseSubscriptionTable,
} from '../src/scraper/investorgain';
import { scrapeMainboardIpos } from '../src/scraper';
import { buildIpoId, decodeCfEmail, parseDayMonth, parseIsoDate, parseNumber, parseRupeeAmount } from '../src/scraper/parse';
import { parse } from 'node-html-parser';
import { fromIst } from '../src/services/time';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const NOW = fromIst(2026, 12, 3, 14, 0);

describe('parse helpers', () => {
  it('parses numbers and rupee amounts', () => {
    expect(parseNumber('₹1,112.60 Cr')).toBe(1112.6);
    expect(parseNumber('-')).toBeNull();
    expect(parseRupeeAmount('₹ 24 (10.00%)')).toBe(24);
    expect(parseRupeeAmount('₹-- (0.00%)')).toBeNull();
    expect(parseRupeeAmount('₹ -5 (-2.0%)')).toBe(-5);
  });

  it('infers the year closest to now, including across the year boundary', () => {
    expect(parseDayMonth('9-Dec', NOW)).toEqual(fromIst(2026, 12, 9));
    expect(parseDayMonth('5-Jan', NOW, { hour: 17, minute: 0 })).toEqual(fromIst(2027, 1, 5, 17));
    expect(parseDayMonth('28-Dec', fromIst(2027, 1, 2))).toEqual(fromIst(2026, 12, 28));
    expect(parseDayMonth('TBA', NOW)).toBeNull();
    expect(parseIsoDate('2026-12-28', { hour: 10, minute: 0 })).toEqual(fromIst(2026, 12, 28, 10));
    expect(parseIsoDate('bad-date')).toBeNull();
  });

  it('decodes Cloudflare email obfuscation', () => {
    expect(decodeCfEmail('8dc1cdbcb4bfa3bdbd')).toBe('L@192.00');
  });

  it('builds short, Telegram-safe ids', () => {
    const id = buildIpoId('chandra-and-sons-ipo', '3003');
    expect(id).toBe('chandra-and-sons-3003');
    expect(buildIpoId('a'.repeat(80), '1').length).toBeLessThanOrEqual(64);
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('parseGmpTable', () => {
  const result = parseGmpTable(fixture('gmp-table.html'), NOW);
  const byName = new Map(result.ipos.map((i) => [i.companyName, i]));

  it('keeps Mainboard rows only and counts skipped SME/unknown rows', () => {
    expect([...byName.keys()]).toEqual([
      'Bharat Holdings',
      'Chandra & Sons <India>',
      'Deccan Rubber',
      'Falcon Engineering',
      'Ganga Foods',
    ]);
    expect(result.skippedSme).toBe(2);
    expect(result.skippedUnknown).toBe(1);
    expect(result.ipos.every((i) => i.issueType === 'MAINBOARD')).toBe(true);
  });

  it('extracts price, lot, size, GMP and IST dates', () => {
    const c = byName.get('Chandra & Sons <India>')!;
    expect(c).toMatchObject({
      ipoId: 'chandra-and-sons-3003',
      sourceId: '3003',
      priceBandMax: 240,
      lotSize: 60,
      issueSizeCr: 1153.5,
      gmpAmount: 24,
      subTotal: null,
      statusHint: 'UPCOMING',
      sourceUrl: 'https://www.investorgain.com/ipo/chandra-and-sons-ipo/3003/',
    });
    expect(c.openDate).toEqual(fromIst(2026, 12, 8, 10));
    expect(c.closeDate).toEqual(fromIst(2026, 12, 10, 17));
    expect(c.allotmentDate).toEqual(fromIst(2026, 12, 11));
    expect(c.listingDate).toEqual(fromIst(2026, 12, 15));
  });

  it('handles blank cells, "--" GMP and status badges', () => {
    const b = byName.get('Bharat Holdings')!;
    expect(b).toMatchObject({ gmpAmount: null, priceBandMax: null, lotSize: null });
    expect(byName.get('Deccan Rubber')).toMatchObject({ statusHint: 'OPEN', subTotal: 113.88, gmpAmount: 40 });
    expect(byName.get('Deccan Rubber')!.closeDate).toEqual(fromIst(2026, 12, 3, 17));
    expect(byName.get('Falcon Engineering')!.statusHint).toBe('ALLOTTED');
  });

  it('reads the obfuscated listing price', () => {
    expect(byName.get('Ganga Foods')).toMatchObject({ listingPrice: 192, statusHint: 'LISTED' });
  });

  it('reads comma-separated listing prices like L@1,250.00', () => {
    const cell = parse('<div><a href="/gmp/big-ipo/99/">Big IPO</a> <span class="badge">IPO</span> L@1,250.00 (12.5%)</div>').querySelector('div')!;
    const info = parseNameCell(cell);
    expect(info.listingPrice).toBe(1250);
    expect(info.statusHint).toBe('LISTED');
  });

  it('parses Next.js RSC reportTableData when HTML table drops GMP column', () => {
    const rows = [
      {
        '~id': 1882,
        '~ipo_name': 'Supreet Chemicals',
        '~IPO_Category': 'IPO',
        '~gmp_percent_calc': '4.93',
        'Price (₹)': '142',
        Lot: '105',
        'IPO Size': '₹400.00 Cr',
        Sub: '45.24x',
        '~Srt_Open': '2026-12-22',
        '~Srt_Close': '2026-12-24',
        '~Srt_BoA_Dt': '2026-12-28',
        '~Str_Listing': '2026-12-30',
        '~urlrewrite_folder_name': '/gmp/supreet-chemicals-ipo/1882/',
        Name: '<a href="/gmp/supreet-chemicals-ipo/1882/" title="Supreet Chemicals">Supreet Chemicals</a> <span class="badge">IPO</span><span class="badge">C</span>',
      },
      {
        '~id': 2488,
        '~ipo_name': 'Conceptia Technologies',
        '~IPO_Category': 'SME',
        '~gmp_percent_calc': '61.73',
        'Price (₹)': '81',
        Lot: '1600',
        Name: '<a href="/gmp/conceptia-technologies-ipo/2488/">Conceptia Technologies</a> <span class="badge">NSE SME</span><span class="badge">U</span>',
      },
    ];
    const rscChunk = JSON.stringify(JSON.stringify({ reportTableData: rows }));
    const html = `<html><body><table id="reportTable"><thead><tr><th>Name</th><th>Price</th></tr></thead><tbody></tbody></table><script>self.__next_f.push([1,${rscChunk}])</script></body></html>`;
    const res = parseGmpTable(html, NOW);
    expect(res.ipos).toHaveLength(1);
    expect(res.skippedSme).toBe(1);
    expect(res.ipos[0]).toMatchObject({
      ipoId: 'supreet-chemicals-1882',
      priceBandMax: 142,
      gmpAmount: 7,
      subTotal: 45.24,
      sourceUrl: 'https://www.investorgain.com/ipo/supreet-chemicals-ipo/1882/',
    });
    expect(res.ipos[0]!.openDate).toEqual(fromIst(2026, 12, 22, 10));
    expect(res.ipos[0]!.closeDate).toEqual(fromIst(2026, 12, 24, 17));
    expect(gmpFromPct(539, '47.87')).toBe(258);
    expect(gmpFromPct(98, '0.31')).toBe(0.3);
  });

  it('throws on an unrecognised page or a #reportTable missing the GMP column', () => {
    expect(() => parseGmpTable('<html><body>Access denied</body></html>', NOW)).toThrow(/GMP table not found/);
    expect(() =>
      parseGmpTable('<table id="reportTable"><thead><tr><th>Name</th><th>Price</th></tr></thead><tbody><tr><td>a</td><td>b</td><td>c</td></tr></tbody></table>', NOW),
    ).toThrow(/GMP table not found/);
  });
});

describe('parseSubscriptionTable', () => {
  it('returns category-wise multiples for Mainboard rows only', () => {
    const subs = parseSubscriptionTable(fixture('subscription-table.html'));
    expect(subs.map((s) => s.companyName)).toEqual(['Deccan Rubber', 'Falcon Engineering']);
    expect(subs[0]).toMatchObject({ sourceId: '3004', subTotal: 113.88, subQib: 98.12, subNii: 176.95, subRetail: 88.4 });
  });
});

describe('parseDetailPage', () => {
  it('extracts registrar, allotment link and full price band', () => {
    expect(parseDetailPage(fixture('detail-page.html'))).toEqual({
      registrarName: 'KFin Technologies Limited',
      registrarUrl: 'https://ipostatus.kfintech.com/',
      priceBandMin: 228,
      priceBandMax: 240,
      listingPrice: null,
      gmpAmount: null,
    });
  });

  it('extracts exact active GMP from gmpData and detects Next.js redirects', () => {
    const payload = JSON.stringify({
      gmpData: [
        { gmp: '7', gmp_active_record_flag: 1 },
        { gmp: '15', gmp_active_record_flag: 0 },
      ],
      registrar_name: 'MUFG Intime India Pvt.Ltd.',
      issue_price_lower: '134.00',
      issue_price_upper: '142.00',
    });
    const html = `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;
    expect(parseDetailPage(html)).toMatchObject({
      gmpAmount: 7,
      priceBandMin: 134,
      priceBandMax: 142,
      registrarName: 'MUFG Intime India Pvt.Ltd.',
    });
    expect(extractNextRedirect('<script>self.__next_f.push([1,"22:E{\\"digest\\":\\"NEXT_REDIRECT;replace;/ipo/foo-ipo/123/;307;\\"}"])</script>')).toBe(
      'https://www.investorgain.com/ipo/foo-ipo/123/',
    );
  });

  it('falls back to prose + known registrar links', () => {
    const html = '<p><a href="/x">Bigshare Services Pvt Ltd</a> is the registrar of the issue.</p>';
    expect(parseDetailPage(html)).toMatchObject({
      registrarName: 'Bigshare Services Pvt Ltd',
      registrarUrl: 'https://ipo.bigshareonline.com/IPO_Status.html',
    });
  });
});

describe('scrapeMainboardIpos', () => {
  const pages: Record<string, string> = {
    gmp: fixture('gmp-table.html'),
    sub: fixture('subscription-table.html'),
    detail: fixture('detail-page.html'),
  };
  const fakeFetch = vi.fn(async (url: string) => {
    if (url.includes('live-ipo-gmp')) return pages.gmp!;
    if (url.includes('subscription')) return pages.sub!;
    if (url.includes('/gmp/') || url.includes('/ipo/')) return pages.detail!;
    throw new Error('unexpected url');
  });

  it('merges subscription and detail data, bounded by detailLimit', async () => {
    const res = await scrapeMainboardIpos({
      now: NOW,
      fetchText: fakeFetch,
      needsDetail: (id) => id === 'chandra-and-sons-3003',
      detailLimit: 1,
    });
    const deccan = res.ipos.find((i) => i.sourceId === '3004')!;
    expect(deccan).toMatchObject({ subQib: 98.12, subNii: 176.95, subRetail: 88.4, subTotal: 113.88 });
    const chandra = res.ipos.find((i) => i.sourceId === '3003')!;
    expect(chandra).toMatchObject({ priceBandMin: 228, priceBandMax: 240, registrarName: 'KFin Technologies Limited' });
    expect(res.warnings).toEqual([]);
  });

  it('fetches details for closed/allotted IPOs first and never for listed ones', async () => {
    const seen: string[] = [];
    const tracking = vi.fn(async (url: string) => {
      if (url.includes('live-ipo-gmp')) return pages.gmp!;
      if (url.includes('subscription')) return pages.sub!;
      seen.push(url);
      return '<html></html>';
    });
    await scrapeMainboardIpos({ now: NOW, fetchText: tracking, detailLimit: 2 });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain('falcon-engineering');
    expect(seen[1]).toContain('deccan-rubber');
    expect(seen.some((u) => u.includes('ganga-foods'))).toBe(false);
  });

  it('ignores a detail price band that contradicts the table price', async () => {
    const res = await scrapeMainboardIpos({
      now: NOW,
      fetchText: async (url: string) =>
        url.includes('live-ipo-gmp') ? pages.gmp! : url.includes('subscription') ? pages.sub! : pages.detail!,
      needsDetail: (id) => id === 'deccan-rubber-3004',
    });
    expect(res.ipos.find((i) => i.sourceId === '3004')!.priceBandMin).toBeNull(); // 228 > 172
  });

  it('degrades gracefully when the subscription page fails', async () => {
    const flaky = vi.fn(async (url: string) => {
      if (url.includes('live-ipo-gmp')) return pages.gmp!;
      throw new Error('503');
    });
    const res = await scrapeMainboardIpos({ now: NOW, fetchText: flaky, needsDetail: () => false });
    expect(res.ipos).toHaveLength(5);
    expect(res.warnings[0]).toMatch(/subscription source unavailable/);
  });

  it('follows Next.js soft redirects on detail pages and overrides gmpAmount', async () => {
    const redirectHtml =
      '<meta id="__next-page-redirect" http-equiv="refresh" content="1;url=/ipo/deccan-rubber-canonical/3004/">';
    const targetPayload = JSON.stringify({
      gmpData: [{ gmp: '42.5', gmp_active_record_flag: 1 }],
      registrar_name: 'KFin Technologies Limited',
    });
    const targetHtml = `<script>self.__next_f.push([1,${JSON.stringify(targetPayload)}])</script>`;
    const seen: string[] = [];
    const res = await scrapeMainboardIpos({
      now: NOW,
      fetchText: async (url: string) => {
        seen.push(url);
        if (url.includes('live-ipo-gmp')) return pages.gmp!;
        if (url.includes('subscription')) return pages.sub!;
        if (url.includes('deccan-rubber-canonical')) return targetHtml;
        return redirectHtml;
      },
      needsDetail: (id) => id === 'deccan-rubber-3004',
    });
    expect(seen).toContain('https://www.investorgain.com/ipo/deccan-rubber-canonical/3004/');
    expect(res.ipos.find((i) => i.sourceId === '3004')!.gmpAmount).toBe(42.5);
  });

  it('throws when the GMP page is unavailable', async () => {
    const down = vi.fn().mockRejectedValue(new Error('timeout'));
    await expect(scrapeMainboardIpos({ now: NOW, fetchText: down })).rejects.toThrow(/GMP source unavailable/);
  });
});
