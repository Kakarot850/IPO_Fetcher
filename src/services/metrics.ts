import { STATUS_ORDER, type IpoStatus } from '../domain/types';
import { DAY_MS, IST_ALLOTMENT_TIME, IST_LISTING_TIME, HOUR_MS } from './time';

export interface DerivedMetrics {
  gmpPercentage: number | null;
  estimatedLotProfit: number | null;
  minRetailInvestment: number | null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** gmp % = gmp / upper price band × 100; lot profit = gmp × lot size; min retail = upper band × lot. */
export function computeDerivedMetrics(input: {
  priceBandMax: number | null;
  lotSize: number | null;
  gmpAmount: number | null;
}): DerivedMetrics {
  const { priceBandMax, lotSize, gmpAmount } = input;
  return {
    gmpPercentage:
      gmpAmount != null && priceBandMax != null && priceBandMax > 0 ? round2((gmpAmount / priceBandMax) * 100) : null,
    estimatedLotProfit: gmpAmount != null && lotSize != null ? round2(gmpAmount * lotSize) : null,
    minRetailInvestment: priceBandMax != null && lotSize != null ? round2(priceBandMax * lotSize) : null,
  };
}

/** Listing gain % against the upper price band (the retail issue price). */
export function computeListingGainPct(listingPrice: number | null, priceBandMax: number | null): number | null {
  if (listingPrice == null || priceBandMax == null || priceBandMax <= 0) return null;
  return round2(((listingPrice - priceBandMax) / priceBandMax) * 100);
}

export function maxStatus(a: IpoStatus, b: IpoStatus | null): IpoStatus {
  if (!b) return a;
  return STATUS_ORDER.indexOf(b) > STATUS_ORDER.indexOf(a) ? b : a;
}

/**
 * Lifecycle status from the IST schedule, upgraded (never downgraded) by the source's own hint.
 * openDate/closeDate are exact instants; allotment/listing dates are IST midnights.
 */
export function deriveStatus(
  ipo: {
    openDate: Date | null;
    closeDate: Date | null;
    allotmentDate: Date | null;
    listingDate: Date | null;
    listingPrice: number | null;
  },
  now: Date,
  hint: IpoStatus | null = null,
): IpoStatus {
  const t = now.getTime();
  let status: IpoStatus = 'UPCOMING';
  if (ipo.openDate && t >= ipo.openDate.getTime()) status = 'OPEN';
  if (ipo.closeDate && t >= ipo.closeDate.getTime()) status = 'CLOSED';
  if (
    ipo.allotmentDate &&
    t >= ipo.allotmentDate.getTime() + IST_ALLOTMENT_TIME.hour * HOUR_MS &&
    status === 'CLOSED'
  ) {
    status = 'ALLOTTED';
  }
  if (ipo.listingPrice != null || (ipo.listingDate && t >= ipo.listingDate.getTime() + IST_LISTING_TIME.hour * HOUR_MS)) {
    status = 'LISTED';
  }
  return maxStatus(status, hint);
}

/** True when the listing happened long enough ago that the IPO can stop being tracked actively. */
export function isStale(listingDate: Date | null, now: Date, days = 7): boolean {
  return listingDate != null && now.getTime() - listingDate.getTime() > days * DAY_MS;
}
