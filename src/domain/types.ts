export type IpoStatus = 'UPCOMING' | 'OPEN' | 'CLOSED' | 'ALLOTTED' | 'LISTED';
export type FilterMode = 'HIGHLIGHT' | 'STRICT';
export type IssueType = 'MAINBOARD';

export const STATUS_ORDER: readonly IpoStatus[] = ['UPCOMING', 'OPEN', 'CLOSED', 'ALLOTTED', 'LISTED'];

/** Structural view of a stored IPO row (Prisma's `Ipo` satisfies this). */
export interface IpoView {
  ipoId: string;
  companyName: string;
  issueType: IssueType;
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
  firstSeenAt: Date;
}

/** Per-group settings (Prisma's `Group` satisfies this). */
export interface GroupSettings {
  chatId: bigint;
  title?: string | null;
  minGainPct: number;
  filterMode: FilterMode;
  dailyDigestEnabled: boolean;
  autoPinActive: boolean;
  lastPinnedMessageId?: number | null;
  createdAt: Date;
}

/** A normalized record produced by the scraper layer (always Mainboard). */
export interface ScrapedIpo {
  sourceId: string; // stable id from the source, used to merge pages
  ipoId: string;
  companyName: string;
  issueType: IssueType;
  priceBandMin: number | null;
  priceBandMax: number | null;
  lotSize: number | null;
  issueSizeCr: number | null;
  openDate: Date | null; // 10:00 IST on the open day
  closeDate: Date | null; // 17:00 IST on the close day
  allotmentDate: Date | null; // 00:00 IST on the allotment day
  listingDate: Date | null; // 00:00 IST on the listing day
  gmpAmount: number | null;
  subQib: number | null;
  subNii: number | null;
  subRetail: number | null;
  subTotal: number | null;
  registrarName: string | null;
  registrarUrl: string | null;
  listingPrice: number | null;
  sourceUrl: string | null;
  /** Status reported by the source, used to upgrade the date-derived status. */
  statusHint: IpoStatus | null;
}
