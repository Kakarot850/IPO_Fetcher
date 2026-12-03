import type { IpoView } from '../../src/domain/types';
import { fromIst } from '../../src/services/time';

/** A fully populated OPEN Mainboard IPO closing 3 Dec 2026 at 17:00 IST. */
export function makeIpo(over: Partial<IpoView> = {}): IpoView {
  return {
    ipoId: 'deccan-rubber-3004',
    companyName: 'Deccan Rubber',
    issueType: 'MAINBOARD',
    priceBandMin: 163,
    priceBandMax: 172,
    lotSize: 87,
    minRetailInvestment: 14964,
    issueSizeCr: 125.16,
    openDate: fromIst(2026, 12, 1, 10),
    closeDate: fromIst(2026, 12, 3, 17),
    allotmentDate: fromIst(2026, 12, 4),
    listingDate: fromIst(2026, 12, 8),
    gmpAmount: 40,
    gmpPercentage: 23.26,
    previousGmpAmount: 34,
    gmpDailyDelta: 6,
    estimatedLotProfit: 3480,
    subQib: 98.12,
    subNii: 176.95,
    subRetail: 88.4,
    subTotal: 113.88,
    registrarName: 'KFin Technologies Limited',
    registrarUrl: 'https://ipostatus.kfintech.com/',
    listingPrice: null,
    actualListingGainPct: null,
    status: 'OPEN',
    firstSeenAt: fromIst(2026, 11, 25, 9),
    ...over,
  };
}
