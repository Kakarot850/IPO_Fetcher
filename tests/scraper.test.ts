import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseDetailPage, parseGmpTable, parseSubscriptionTable } from '../src/scraper/investorgain';
import { scrapeMainboardIpos } from '../src/scraper';
import { buildIpoId, decodeCfEmail, parseDayMonth, parseNumber, parseRupeeAmount } from '../src/scraper/parse';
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
      sourceUrl: 'https://www.investorgain.com/gmp/chandra-and-sons-ipo/3003/',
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

  it('throws on an unrecognised page', () => {
    expect(() => parseGmpTable('<html><body>Access denied</body></html>', NOW)).toThrow(/GMP table not found/);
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
    });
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
    if (url.includes('/gmp/')) return pages.detail!;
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

  it('throws when the GMP page is unavailable', async () => {
    const down = vi.fn().mockRejectedValue(new Error('timeout'));
    await expect(scrapeMainboardIpos({ now: NOW, fetchText: down })).rejects.toThrow(/GMP source unavailable/);
  });
});
