import type { ScrapedIpo } from '../domain/types';
import { fetchText as defaultFetchText, type FetchText } from './http';
import {
  extractNextRedirect,
  parseDetailPage,
  parseGmpTable,
  parseSubscriptionTable,
  type SubscriptionFigures,
} from './investorgain';
import { nameKey } from './parse';
import { registrarAllotmentUrl } from './registrars';

export const DEFAULT_GMP_URL = 'https://www.investorgain.com/report/live-ipo-gmp/331/';
export const DEFAULT_SUBSCRIPTION_URL = 'https://www.investorgain.com/report/ipo-subscription-live/333/';

export interface ScrapeOptions {
  now: Date;
  fetchText?: FetchText;
  gmpUrl?: string;
  subscriptionUrl?: string;
  /** Returns true when an IPO still lacks registrar/price-band details. */
  needsDetail?: (ipoId: string) => boolean;
  detailLimit?: number;
}

export interface ScrapeResult {
  ipos: ScrapedIpo[];
  skippedSme: number;
  warnings: string[];
}

/** Merges subscription figures into GMP rows by source id, falling back to normalized name. */
export function mergeSubscriptions(ipos: ScrapedIpo[], subs: SubscriptionFigures[]): ScrapedIpo[] {
  const byId = new Map(subs.filter((s) => s.sourceId).map((s) => [s.sourceId!, s]));
  const byName = new Map(subs.map((s) => [nameKey(s.companyName), s]));
  return ipos.map((ipo) => {
    const sub = byId.get(ipo.sourceId) ?? byName.get(nameKey(ipo.companyName));
    if (!sub) return ipo;
    return {
      ...ipo,
      subQib: sub.subQib ?? ipo.subQib,
      subNii: sub.subNii ?? ipo.subNii,
      subRetail: sub.subRetail ?? ipo.subRetail,
      subTotal: sub.subTotal ?? ipo.subTotal,
    };
  });
}

/**
 * Fetches the GMP and subscription pages in parallel, keeps Mainboard rows only,
 * and enriches a bounded number of IPOs with detail-page data (registrar, price band).
 * A failing GMP page throws (nothing to sync); other failures degrade to warnings.
 */
export async function scrapeMainboardIpos(opts: ScrapeOptions): Promise<ScrapeResult> {
  const fetchText = opts.fetchText ?? defaultFetchText;
  const warnings: string[] = [];

  const [gmpRes, subRes] = await Promise.allSettled([
    fetchText(opts.gmpUrl ?? DEFAULT_GMP_URL),
    fetchText(opts.subscriptionUrl ?? DEFAULT_SUBSCRIPTION_URL),
  ]);
  if (gmpRes.status === 'rejected') throw new Error(`GMP source unavailable: ${String(gmpRes.reason)}`);

  const gmp = parseGmpTable(gmpRes.value, opts.now);
  let ipos = gmp.ipos;

  if (subRes.status === 'fulfilled') {
    try {
      ipos = mergeSubscriptions(ipos, parseSubscriptionTable(subRes.value));
    } catch (err) {
      warnings.push(`subscription parse failed: ${String(err)}`);
    }
  } else {
    warnings.push(`subscription source unavailable: ${String(subRes.reason)}`);
  }

  // Closed/allotted IPOs need the registrar link soonest, then open ones; listed ones never.
  const needsDetail = opts.needsDetail ?? (() => true);
  const detailPriority = (ipo: ScrapedIpo) =>
    ipo.statusHint === 'ALLOTTED' || ipo.statusHint === 'CLOSED' ? 0 : ipo.statusHint === 'OPEN' ? 1 : 2;
  const detailTargets = ipos
    .filter((ipo) => ipo.sourceUrl && ipo.statusHint !== 'LISTED' && needsDetail(ipo.ipoId))
    .sort((a, b) => detailPriority(a) - detailPriority(b))
    .slice(0, opts.detailLimit ?? 3);

  const details = await Promise.allSettled(
    detailTargets.map(async (ipo) => {
      let html = await fetchText(ipo.sourceUrl!, { retries: 1 });
      const redirect = extractNextRedirect(html);
      if (redirect && redirect !== ipo.sourceUrl) {
        html = await fetchText(redirect, { retries: 1 });
      }
      return [ipo.ipoId, parseDetailPage(html)] as const;
    }),
  );
  const detailById = new Map<string, ReturnType<typeof parseDetailPage>>();
  for (const d of details) {
    if (d.status === 'fulfilled') detailById.set(d.value[0], d.value[1]);
    else warnings.push(`detail fetch failed: ${String(d.reason)}`);
  }

  ipos = ipos.map((ipo) => {
    const d = detailById.get(ipo.ipoId);
    if (!d) return ipo;
    return {
      ...ipo,
      gmpAmount: d.gmpAmount ?? ipo.gmpAmount,
      listingPrice: ipo.listingPrice ?? d.listingPrice,
      registrarName: d.registrarName ?? ipo.registrarName,
      registrarUrl: d.registrarUrl ?? registrarAllotmentUrl(d.registrarName) ?? ipo.registrarUrl,
      // Only trust the detail band if it is consistent with the table's upper price.
      priceBandMin:
        d.priceBandMin != null && (ipo.priceBandMax == null || d.priceBandMin <= ipo.priceBandMax)
          ? d.priceBandMin
          : ipo.priceBandMin,
      priceBandMax: ipo.priceBandMax ?? d.priceBandMax,
    };
  });

  return { ipos, skippedSme: gmp.skippedSme, warnings };
}
