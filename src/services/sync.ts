import type { Db } from '../db';
import { STATUS_ORDER, type IpoStatus, type IpoView, type ScrapedIpo } from '../domain/types';
import { computeDerivedMetrics, computeListingGainPct, deriveStatus, maxStatus } from './metrics';
import { DAY_MS, istDateKey } from './time';

/** Columns written to `ipos` on every sync (everything except ipo_id / first_seen_at). */
export interface IpoRowData {
  companyName: string;
  issueType: 'MAINBOARD';
  priceBandMin: number | null;
  priceBandMax: number | null;
  lotSize: number | null;
  minRetailInvestment: number | null;
  issueSizeCr: number | null;
  openDate: Date | null;
  closeDate: Date | null;
  allotmentDate: Date | null;
  listingDate: Date | null;
  gmpAmount: number | null;
  gmpPercentage: number | null;
  previousGmpAmount: number | null;
  gmpDailyDelta: number | null;
  estimatedLotProfit: number | null;
  subQib: number | null;
  subNii: number | null;
  subRetail: number | null;
  subTotal: number | null;
  registrarName: string | null;
  registrarUrl: string | null;
  listingPrice: number | null;
  actualListingGainPct: number | null;
  status: IpoStatus;
  sourceUrl: string | null;
}

type Existing = Partial<IpoView> & { sourceUrl?: string | null };

function keep<T>(fresh: T | null | undefined, old: T | null | undefined): T | null {
  return fresh ?? old ?? null;
}

/** Rejects anything that is not a Mainboard issue (CLAUDE.md rule 4). */
export function isMainboard(ipo: { issueType: string }): boolean {
  return ipo.issueType === 'MAINBOARD';
}

/**
 * Merges a freshly scraped record into the stored row. Known values are never erased by
 * a blank cell; GMP is frozen once the IPO lists so the final pre-listing GMP is preserved.
 */
export function buildIpoRow(
  existing: Existing | null,
  s: ScrapedIpo,
  now: Date,
  previousDayGmp: number | null,
): IpoRowData {
  const priceBandMax = keep(s.priceBandMax, existing?.priceBandMax);
  const lotSize = keep(s.lotSize, existing?.lotSize);
  const listingPrice = keep(s.listingPrice, existing?.listingPrice);
  const dates = {
    openDate: keep(s.openDate, existing?.openDate),
    closeDate: keep(s.closeDate, existing?.closeDate),
    allotmentDate: keep(s.allotmentDate, existing?.allotmentDate),
    listingDate: keep(s.listingDate, existing?.listingDate),
  };
  const status = maxStatus(
    deriveStatus({ ...dates, listingPrice }, now, s.statusHint),
    (existing?.status as IpoStatus | undefined) ?? null,
  );

  const alreadyListed = existing?.status === 'LISTED';
  const gmpAmount = alreadyListed ? (existing?.gmpAmount ?? null) : keep(s.gmpAmount, existing?.gmpAmount);
  const derived = computeDerivedMetrics({ priceBandMax, lotSize, gmpAmount });
  const previousGmpAmount = alreadyListed ? (existing?.previousGmpAmount ?? null) : previousDayGmp;
  const gmpDailyDelta =
    alreadyListed
      ? (existing?.gmpDailyDelta ?? null)
      : gmpAmount != null && previousGmpAmount != null
        ? Math.round((gmpAmount - previousGmpAmount) * 100) / 100
        : null;

  return {
    companyName: s.companyName || existing?.companyName || s.ipoId,
    issueType: 'MAINBOARD',
    priceBandMin: sanePriceBandMin(keep(s.priceBandMin, existing?.priceBandMin), priceBandMax),
    priceBandMax,
    lotSize,
    minRetailInvestment: derived.minRetailInvestment,
    issueSizeCr: keep(s.issueSizeCr, existing?.issueSizeCr),
    ...dates,
    gmpAmount,
    gmpPercentage: derived.gmpPercentage,
    previousGmpAmount,
    gmpDailyDelta,
    estimatedLotProfit: derived.estimatedLotProfit,
    subQib: keep(s.subQib, existing?.subQib),
    subNii: keep(s.subNii, existing?.subNii),
    subRetail: keep(s.subRetail, existing?.subRetail),
    subTotal: keep(s.subTotal, existing?.subTotal),
    registrarName: keep(s.registrarName, existing?.registrarName),
    registrarUrl: keep(s.registrarUrl, existing?.registrarUrl),
    listingPrice,
    actualListingGainPct: computeListingGainPct(listingPrice, priceBandMax),
    status,
    sourceUrl: keep(s.sourceUrl, existing?.sourceUrl),
  };
}

/** Lower band defaults to the upper band and can never exceed it. */
function sanePriceBandMin(min: number | null, max: number | null): number | null {
  if (min == null) return max;
  if (max != null && min > max) return max;
  return min;
}

export interface SyncResult {
  upserted: number;
  created: string[];
  transitions: Array<{ ipoId: string; from: IpoStatus | null; to: IpoStatus }>;
  rejected: number;
}

type SyncDb = Pick<Db, 'ipo' | 'gmpHistory'>;

/** Upserts scraped Mainboard IPOs and the day's GMP snapshot (one row per IPO per IST day). */
export async function syncIpos(db: SyncDb, scraped: ScrapedIpo[], now: Date): Promise<SyncResult> {
  const valid = scraped.filter(isMainboard);
  const result: SyncResult = { upserted: 0, created: [], transitions: [], rejected: scraped.length - valid.length };
  if (valid.length === 0) return result;

  const ids = valid.map((s) => s.ipoId);
  const today = istDateKey(now);
  const lookback = istDateKey(new Date(now.getTime() - 10 * DAY_MS));

  const [existingRows, historyRows] = await Promise.all([
    db.ipo.findMany({ where: { ipoId: { in: ids } } }),
    db.gmpHistory.findMany({
      where: { ipoId: { in: ids }, dateBucket: { lt: today, gte: lookback } },
      orderBy: { dateBucket: 'desc' },
    }),
  ]);
  const existingById = new Map(existingRows.map((r) => [r.ipoId, r]));
  const prevGmpById = new Map<string, number>();
  for (const h of historyRows) if (!prevGmpById.has(h.ipoId)) prevGmpById.set(h.ipoId, h.gmpAmount);

  for (const s of valid) {
    const existing = existingById.get(s.ipoId) ?? null;
    const row = buildIpoRow(existing, s, now, prevGmpById.get(s.ipoId) ?? null);
    await db.ipo.upsert({ where: { ipoId: s.ipoId }, create: { ipoId: s.ipoId, ...row }, update: row });
    result.upserted++;
    if (!existing) result.created.push(s.ipoId);
    if (existing?.status !== row.status) {
      result.transitions.push({ ipoId: s.ipoId, from: (existing?.status as IpoStatus) ?? null, to: row.status });
    }
    if (row.gmpAmount != null && row.status !== 'LISTED') {
      const snapshot = { gmpAmount: row.gmpAmount, gmpPercentage: row.gmpPercentage, subTotal: row.subTotal, capturedAt: now };
      await db.gmpHistory.upsert({
        where: { ipoId_dateBucket: { ipoId: s.ipoId, dateBucket: today } },
        create: { ipoId: s.ipoId, dateBucket: today, ...snapshot },
        update: snapshot,
      });
    }
  }
  return result;
}

/**
 * Advances the status of tracked IPOs from the IST schedule alone, so allotment/listing
 * alerts still fire after the source stops listing an IPO.
 */
export async function refreshStatuses(db: Pick<Db, 'ipo'>, now: Date): Promise<number> {
  const active = await db.ipo.findMany({ where: { status: { in: ['UPCOMING', 'OPEN', 'CLOSED', 'ALLOTTED'] } } });
  let changed = 0;
  for (const ipo of active) {
    const next = deriveStatus(ipo, now, ipo.status);
    if (STATUS_ORDER.indexOf(next) > STATUS_ORDER.indexOf(ipo.status)) {
      await db.ipo.update({ where: { ipoId: ipo.ipoId }, data: { status: next } });
      changed++;
    }
  }
  return changed;
}
