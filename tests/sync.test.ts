import { describe, expect, it, vi } from 'vitest';
import type { ScrapedIpo } from '../src/domain/types';
import { buildIpoRow, syncIpos } from '../src/services/sync';
import { fromIst } from '../src/services/time';

const NOW = fromIst(2026, 12, 3, 14, 0);

function scraped(over: Partial<ScrapedIpo> = {}): ScrapedIpo {
  return {
    sourceId: '1',
    ipoId: 'deccan-rubber-1',
    companyName: 'Deccan Rubber',
    issueType: 'MAINBOARD',
    priceBandMin: null,
    priceBandMax: 172,
    lotSize: 87,
    issueSizeCr: 125.16,
    openDate: fromIst(2026, 12, 1, 10),
    closeDate: fromIst(2026, 12, 3, 17),
    allotmentDate: fromIst(2026, 12, 4),
    listingDate: fromIst(2026, 12, 8),
    gmpAmount: 40,
    subQib: null,
    subNii: null,
    subRetail: null,
    subTotal: 113.88,
    registrarName: null,
    registrarUrl: null,
    listingPrice: null,
    sourceUrl: null,
    statusHint: 'OPEN',
    ...over,
  };
}

describe('buildIpoRow', () => {
  it('computes derived metrics and the day-over-day delta', () => {
    const row = buildIpoRow(null, scraped(), NOW, 34);
    expect(row).toMatchObject({
      status: 'OPEN',
      gmpPercentage: 23.26,
      estimatedLotProfit: 3480,
      minRetailInvestment: 14964,
      previousGmpAmount: 34,
      gmpDailyDelta: 6,
      priceBandMin: 172, // falls back to the upper band when unknown
    });
  });

  it('never erases known values with blank cells', () => {
    const existing = { registrarName: 'KFin', registrarUrl: 'https://k', priceBandMin: 163, subQib: 9, gmpAmount: 38 };
    const row = buildIpoRow(existing, scraped({ gmpAmount: null }), NOW, null);
    expect(row).toMatchObject({ registrarName: 'KFin', priceBandMin: 163, subQib: 9, gmpAmount: 38, gmpDailyDelta: null });
  });

  it('freezes GMP after listing and computes the listing gain', () => {
    const existing = { status: 'LISTED' as const, gmpAmount: 40, previousGmpAmount: 35, gmpDailyDelta: 5, listingPrice: 210 };
    const row = buildIpoRow(existing, scraped({ gmpAmount: 2, listingPrice: 210, statusHint: 'LISTED' }), NOW, 1);
    expect(row).toMatchObject({ gmpAmount: 40, gmpDailyDelta: 5, actualListingGainPct: 22.09, status: 'LISTED' });
  });

  it('never lets the lower price band exceed the upper band', () => {
    expect(buildIpoRow(null, scraped({ priceBandMin: 228, priceBandMax: 172 }), NOW, null).priceBandMin).toBe(172);
  });

  it('never downgrades a stored status', () => {
    const row = buildIpoRow({ status: 'ALLOTTED' }, scraped({ statusHint: 'OPEN' }), NOW, null);
    expect(row.status).toBe('ALLOTTED');
  });
});

describe('syncIpos', () => {
  function fakeDb(existing: unknown[] = [], history: unknown[] = []) {
    return {
      ipo: { findMany: vi.fn().mockResolvedValue(existing), upsert: vi.fn().mockResolvedValue({}) },
      gmpHistory: { findMany: vi.fn().mockResolvedValue(history), upsert: vi.fn().mockResolvedValue({}) },
    };
  }

  it('rejects non-Mainboard records before touching the database', async () => {
    const db = fakeDb();
    const sme = { ...scraped(), issueType: 'SME' } as unknown as ScrapedIpo;
    const res = await syncIpos(db as never, [sme], NOW);
    expect(res).toMatchObject({ upserted: 0, rejected: 1 });
    expect(db.ipo.upsert).not.toHaveBeenCalled();
  });

  it('upserts, snapshots today\'s GMP and reports new IPOs and transitions', async () => {
    const db = fakeDb([], [{ ipoId: 'deccan-rubber-1', dateBucket: '2026-12-02', gmpAmount: 34 }]);
    const res = await syncIpos(db as never, [scraped()], NOW);
    expect(res.created).toEqual(['deccan-rubber-1']);
    expect(res.transitions).toEqual([{ ipoId: 'deccan-rubber-1', from: null, to: 'OPEN' }]);
    const upsertArg = db.ipo.upsert.mock.calls[0]![0];
    expect(upsertArg.update.gmpDailyDelta).toBe(6);
    const histArg = db.gmpHistory.upsert.mock.calls[0]![0];
    expect(histArg.where.ipoId_dateBucket).toEqual({ ipoId: 'deccan-rubber-1', dateBucket: '2026-12-03' });
  });

  it('skips the snapshot when GMP is unknown', async () => {
    const db = fakeDb();
    await syncIpos(db as never, [scraped({ gmpAmount: null })], NOW);
    expect(db.gmpHistory.upsert).not.toHaveBeenCalled();
  });
});
