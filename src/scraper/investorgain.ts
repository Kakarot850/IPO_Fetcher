/**
 * Parsers for InvestorGain report pages (server-rendered HTML tables & Next.js RSC payloads):
 *  - Live IPO GMP:        /report/live-ipo-gmp/331/          (price, lot, size, dates, GMP, total sub)
 *  - Live subscription:   /report/ipo-subscription-live/333/ (QIB / NII / RII / total)
 *  - Per-IPO detail page: /ipo/<slug>/<id>/                  (exact GMP, registrar, lower price band, allotment link)
 *
 * Each row's name cell carries an issue-type badge: "IPO" for Mainboard, "NSE SME"/"BSE SME" for SME.
 * Only rows that positively identify as Mainboard are returned.
 */
import { parse, type HTMLElement } from 'node-html-parser';
import type { IpoStatus, ScrapedIpo } from '../domain/types';
import { IST_CLOSE_TIME, IST_OPEN_TIME } from '../services/time';
import {
  buildIpoId,
  cleanText,
  deobfuscateCloudflare,
  parseDayMonth,
  parseIsoDate,
  parseNumber,
  parseRupeeAmount,
} from './parse';
import { registrarAllotmentUrl } from './registrars';

export const INVESTORGAIN_BASE = 'https://www.investorgain.com';

type Row = Map<string, HTMLElement>;

function normLabel(label: string): string {
  return label
    .replace(/&#?\w+;/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

function pick(row: Row, ...aliases: string[]): HTMLElement | undefined {
  for (const alias of aliases) {
    const cell = row.get(alias);
    if (cell) return cell;
  }
  return undefined;
}

function cellText(cell: HTMLElement | undefined): string {
  return cell ? cleanText(cell.text) : '';
}

/** Reads a table into label→cell maps, using data-label attributes or falling back to header order. */
export function readTable(table: HTMLElement): Row[] {
  const headers = table.querySelectorAll('thead th').map((th) => normLabel(th.text));
  const rows: Row[] = [];
  for (const tr of table.querySelectorAll('tbody tr')) {
    const cells = tr.querySelectorAll('td');
    if (cells.length < 3) continue;
    const row: Row = new Map();
    cells.forEach((td, i) => {
      const label = td.getAttribute('data-label');
      const key = label ? normLabel(label) : headers[i];
      if (key && !row.has(key)) row.set(key, td);
    });
    rows.push(row);
  }
  return rows;
}

function hasHeader(table: HTMLElement, requiredHeader: string): boolean {
  return table.querySelectorAll('thead th').some((th) => normLabel(th.text) === requiredHeader);
}

function findTable(root: HTMLElement, requiredHeader: string): HTMLElement | null {
  const byId = root.querySelector('#reportTable');
  if (byId && hasHeader(byId, requiredHeader)) return byId;
  return root.querySelectorAll('table').find((t) => hasHeader(t, requiredHeader)) ?? null;
}

/** Rewrites legacy `/gmp/<slug>/<id>/` links to `/ipo/<slug>/<id>/` and resolves against INVESTORGAIN_BASE. */
export function normalizeDetailUrl(href: string | null | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed) return null;
  try {
    const resolved = new URL(trimmed, INVESTORGAIN_BASE);
    if (resolved.hostname.endsWith('investorgain.com')) {
      const m = resolved.pathname.match(/^\/gmp\/([^/]+\/\d+\/?)/);
      if (m) resolved.pathname = `/ipo/${m[1]}`;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

/** Extracts and concatenates all Next.js RSC string chunks embedded in `self.__next_f.push([1, "..."])`. */
export function extractRscPayload(html: string): string {
  const parts: string[] = [];
  const re = /\bself\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/gs;
  for (const m of html.matchAll(re)) {
    try {
      const parsed: unknown = JSON.parse(m[1]!);
      if (typeof parsed === 'string') parts.push(parsed);
    } catch {
      // Ignore malformed chunk and continue.
    }
  }
  return parts.join('');
}

/** Parses the JSON object or array immediately following `key` using balanced bracket scanning. */
export function extractJsonAfterKey(text: string, key: string): unknown | null {
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const idx = text.indexOf(key, searchFrom);
    if (idx === -1) return null;
    let i = idx + key.length;
    while (i < text.length && /\s/.test(text[i]!)) i++;
    const opener = text[i];
    if (opener !== '[' && opener !== '{') {
      searchFrom = idx + key.length;
      continue;
    }
    const closer = opener === '[' ? ']' : '}';
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < text.length; j++) {
      const ch = text[j]!;
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === opener) {
        depth++;
      } else if (ch === closer) {
        depth--;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end === -1) return null;
    try {
      return JSON.parse(text.slice(i, end));
    } catch {
      searchFrom = idx + key.length;
    }
  }
  return null;
}

/**
 * Computes GMP in rupees from upper price band and `~gmp_percent_calc`, rounded to
 * InvestorGain's quote step (₹1 for ≥₹500, ₹0.50 for ≥₹100, ₹0.10 below ₹100).
 */
export function gmpFromPct(priceBandMax: number | null, pctRaw: unknown): number | null {
  if (priceBandMax == null || priceBandMax <= 0 || pctRaw == null) return null;
  const s = String(pctRaw).trim();
  if (!/\d/.test(s)) return null;
  const pct = Number(s);
  if (!Number.isFinite(pct)) return null;
  const raw = (priceBandMax * pct) / 100;
  if (priceBandMax >= 500) return Math.round(raw);
  if (priceBandMax >= 100) return Math.round(raw * 2) / 2;
  return Math.round(raw * 10) / 10;
}

/** Detects Next.js soft redirects embedded on legacy `/gmp/...` pages. */
export function extractNextRedirect(html: string): string | null {
  const nextRedirect = html.match(/NEXT_REDIRECT;replace;(\/[^;\\"]+);/);
  if (nextRedirect?.[1]) return normalizeDetailUrl(nextRedirect[1]);
  const metaRedirect = html.match(/<meta[^>]+id="__next-page-redirect"[^>]+content="[^"]*url=([^"'\s>]+)/i);
  if (metaRedirect?.[1]) return normalizeDetailUrl(metaRedirect[1]);
  return null;
}

export interface NameCellInfo {
  companyName: string;
  href: string | null;
  slug: string | null;
  sourceId: string | null;
  isMainboard: boolean;
  isSme: boolean;
  statusHint: IpoStatus | null;
  listingPrice: number | null;
}

const STATUS_BADGES: Record<string, IpoStatus> = { U: 'UPCOMING', O: 'OPEN', CT: 'OPEN', C: 'CLOSED' };

/** Extracts name, link id, issue type and status hints from an InvestorGain name cell. */
export function parseNameCell(cell: HTMLElement): NameCellInfo {
  const anchor = cell.querySelectorAll('a').find((a) => /\/(gmp|subscription|ipo)\//.test(a.getAttribute('href') ?? ''));
  const href = anchor?.getAttribute('href') ?? null;
  const hrefMatch = href?.match(/\/(?:gmp|subscription|ipo)\/([^/]+)\/(\d+)/);
  const companyName = cleanText(anchor?.getAttribute('title') ?? anchor?.text ?? cell.text.split(/\s{2,}/)[0] ?? '');
  const badges = cell.querySelectorAll('.badge').map((b) => cleanText(b.text).toUpperCase());
  const fullText = cleanText(cell.text);

  const isSme = /\bSME\b|EMERGE/i.test(fullText) || badges.some((b) => b.includes('SME'));
  const isMainboard = !isSme && badges.includes('IPO');

  let statusHint: IpoStatus | null = null;
  for (const b of badges) if (STATUS_BADGES[b]) statusHint = STATUS_BADGES[b]!;
  if (/\ballotted\b/i.test(fullText)) statusHint = 'ALLOTTED';
  const listed = fullText.match(/L@\s*₹?\s*([\d,]+(?:\.\d+)?)/);
  const listingPrice = listed ? Number(listed[1]!.replace(/,/g, '')) : null;
  if (listingPrice != null && Number.isFinite(listingPrice)) statusHint = 'LISTED';

  return {
    companyName,
    href,
    slug: hrefMatch?.[1] ?? null,
    sourceId: hrefMatch?.[2] ?? null,
    isMainboard,
    isSme,
    statusHint,
    listingPrice: listingPrice != null && Number.isFinite(listingPrice) ? listingPrice : null,
  };
}

export interface GmpTableResult {
  ipos: ScrapedIpo[];
  skippedSme: number;
  skippedUnknown: number;
}

function asString(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value);
  return s.trim() ? s : null;
}

function parseGmpFromRscRows(reportRows: unknown[], now: Date): GmpTableResult {
  const result: GmpTableResult = { ipos: [], skippedSme: 0, skippedUnknown: 0 };
  for (const rawRow of reportRows) {
    if (!rawRow || typeof rawRow !== 'object') continue;
    const r = rawRow as Record<string, unknown>;
    const nameHtml = deobfuscateCloudflare(String(r['Name'] ?? ''));
    const nameCell = parse(`<div>${nameHtml}</div>`).querySelector('div')!;
    const info = parseNameCell(nameCell);
    const companyName = info.companyName || cleanText(String(r['~ipo_name'] ?? ''));
    if (!companyName) continue;

    const category = String(r['~IPO_Category'] ?? r['~ipo_category1'] ?? '').toUpperCase();
    if (category.includes('SME') || info.isSme) {
      result.skippedSme++;
      continue;
    }
    if (!info.isMainboard && category !== 'IPO') {
      result.skippedUnknown++;
      continue;
    }

    const priceBandMax = parseNumber(asString(r['Price (₹)'] ?? r['Price']));
    const subText = asString(r['Sub']);
    const rawId = info.sourceId ?? (r['~id'] != null ? String(r['~id']) : null);
    const sourceId = rawId ?? buildIpoId(companyName, null);
    const rawGmp = asString(r['GMP']);
    const gmpAmount =
      rawGmp != null
        ? (parseRupeeAmount(rawGmp) ?? parseNumber(rawGmp))
        : gmpFromPct(priceBandMax, r['~gmp_percent_calc']);
    const rawHref = info.href ?? asString(r['~urlrewrite_folder_name']);

    result.ipos.push({
      sourceId,
      ipoId: buildIpoId(info.slug ?? companyName, rawId),
      companyName,
      issueType: 'MAINBOARD',
      priceBandMin: null,
      priceBandMax,
      lotSize: parseNumber(asString(r['Lot'])),
      issueSizeCr: parseNumber(asString(r['IPO Size'])),
      openDate: parseIsoDate(asString(r['~Srt_Open']), IST_OPEN_TIME) ?? parseDayMonth(asString(r['Open']), now, IST_OPEN_TIME),
      closeDate: parseIsoDate(asString(r['~Srt_Close']), IST_CLOSE_TIME) ?? parseDayMonth(asString(r['Close']), now, IST_CLOSE_TIME),
      allotmentDate: parseIsoDate(asString(r['~Srt_BoA_Dt'])) ?? parseDayMonth(asString(r['BoA Dt']), now),
      listingDate: parseIsoDate(asString(r['~Str_Listing'])) ?? parseDayMonth(asString(r['Listing']), now),
      gmpAmount,
      subQib: null,
      subNii: null,
      subRetail: null,
      subTotal: subText && /\d/.test(subText) ? parseNumber(subText) : null,
      registrarName: null,
      registrarUrl: null,
      listingPrice: info.listingPrice,
      sourceUrl: normalizeDetailUrl(rawHref),
      statusHint: info.statusHint,
    });
  }
  return result;
}

/** Parses the live GMP report into Mainboard-only records. */
export function parseGmpTable(rawHtml: string, now: Date): GmpTableResult {
  const rsc = extractRscPayload(rawHtml);
  if (rsc) {
    const reportRows = extractJsonAfterKey(rsc, '"reportTableData":');
    if (Array.isArray(reportRows) && reportRows.length > 0) {
      return parseGmpFromRscRows(reportRows, now);
    }
  }

  const root = parse(deobfuscateCloudflare(rawHtml));
  const table = findTable(root, 'gmp');
  if (!table) throw new Error('GMP table not found (page layout changed?)');

  const result: GmpTableResult = { ipos: [], skippedSme: 0, skippedUnknown: 0 };
  for (const row of readTable(table)) {
    const nameCell = pick(row, 'name', 'iponame', 'company');
    if (!nameCell) continue;
    const info = parseNameCell(nameCell);
    if (!info.companyName) continue;
    if (info.isSme) {
      result.skippedSme++;
      continue;
    }
    if (!info.isMainboard) {
      result.skippedUnknown++;
      continue;
    }

    const gmpText = cellText(pick(row, 'gmp'));
    const subText = cellText(pick(row, 'sub', 'subscription'));
    const sourceId = info.sourceId ?? buildIpoId(info.companyName, null);
    result.ipos.push({
      sourceId,
      ipoId: buildIpoId(info.slug ?? info.companyName, info.sourceId),
      companyName: info.companyName,
      issueType: 'MAINBOARD',
      priceBandMin: null,
      priceBandMax: parseNumber(cellText(pick(row, 'price', 'ipoprice', 'issueprice'))),
      lotSize: parseNumber(cellText(pick(row, 'lot', 'lotsize'))),
      issueSizeCr: parseNumber(cellText(pick(row, 'iposize', 'issuesize', 'size'))),
      openDate: parseDayMonth(cellText(pick(row, 'open')), now, IST_OPEN_TIME),
      closeDate: parseDayMonth(cellText(pick(row, 'close')), now, IST_CLOSE_TIME),
      allotmentDate: parseDayMonth(cellText(pick(row, 'boadt', 'allotment', 'boa')), now),
      listingDate: parseDayMonth(cellText(pick(row, 'listing', 'listingdate')), now),
      gmpAmount: parseRupeeAmount(gmpText),
      subQib: null,
      subNii: null,
      subRetail: null,
      subTotal: /\d/.test(subText) ? parseNumber(subText) : null,
      registrarName: null,
      registrarUrl: null,
      listingPrice: info.listingPrice,
      sourceUrl: normalizeDetailUrl(info.href),
      statusHint: info.statusHint,
    });
  }
  return result;
}

export interface SubscriptionFigures {
  sourceId: string | null;
  companyName: string;
  subTotal: number | null;
  subQib: number | null;
  subNii: number | null;
  subRetail: number | null;
}

/** Parses the live subscription report (Mainboard rows only). */
export function parseSubscriptionTable(rawHtml: string): SubscriptionFigures[] {
  const root = parse(deobfuscateCloudflare(rawHtml));
  const table = findTable(root, 'qib');
  if (!table) throw new Error('Subscription table not found (page layout changed?)');
  const out: SubscriptionFigures[] = [];
  for (const row of readTable(table)) {
    const nameCell = pick(row, 'name', 'iponame', 'company');
    if (!nameCell) continue;
    const info = parseNameCell(nameCell);
    if (!info.isMainboard) continue;
    const num = (cell: HTMLElement | undefined) => {
      const t = cellText(cell);
      return /\d/.test(t) ? parseNumber(t) : null;
    };
    out.push({
      sourceId: info.sourceId,
      companyName: info.companyName,
      subTotal: num(pick(row, 'total')),
      subQib: num(pick(row, 'qib')),
      subNii: num(pick(row, 'nii', 'hni')),
      subRetail: num(pick(row, 'rii', 'retail')),
    });
  }
  return out;
}

export interface DetailInfo {
  registrarName: string | null;
  registrarUrl: string | null;
  priceBandMin: number | null;
  priceBandMax: number | null;
  listingPrice: number | null;
  gmpAmount: number | null;
}

/** Reads a field from the JSON embedded (escaped or not) in the Next.js page payload. */
function embeddedField(html: string, field: string): string | null {
  const re = new RegExp(`\\\\?"${field}\\\\?"\\s*:\\s*\\\\?"([^"\\\\]*)\\\\?"`);
  const m = html.match(re);
  const value = m?.[1]?.trim();
  return value ? value : null;
}

/** Parses an IPO's detail page for exact GMP, registrar info, and the full price band. */
export function parseDetailPage(html: string): DetailInfo {
  const rsc = extractRscPayload(html);
  const source = rsc ? `${rsc}\n${html}` : html;

  let registrarName = embeddedField(source, 'registrar_name');
  if (!registrarName) {
    const m = source.match(/([A-Z][\w .&()-]{3,80}?)\s*(?:<\/a>)?\s*is the registrar of the issue/);
    registrarName = m?.[1] ? cleanText(m[1].replace(/<[^>]+>/g, '')) : null;
  }
  const allotmentUrl = embeddedField(source, 'ipo_allotment_url');
  const toNum = (v: string | null) => {
    const n = parseNumber(v);
    return n != null && n > 0 ? n : null;
  };

  let gmpAmount: number | null = null;
  const gmpArr = extractJsonAfterKey(rsc || html, '"gmpData":');
  if (Array.isArray(gmpArr) && gmpArr.length > 0) {
    const entries = gmpArr.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
    const active = entries.find((x) => x.gmp_active_record_flag === 1) ?? entries[0];
    const gmpStr = active?.gmp != null ? String(active.gmp).trim() : '';
    if (gmpStr) gmpAmount = parseNumber(gmpStr);
  }

  return {
    registrarName,
    registrarUrl: allotmentUrl && /^https?:\/\//.test(allotmentUrl) ? allotmentUrl : registrarAllotmentUrl(registrarName),
    priceBandMin: toNum(embeddedField(source, 'issue_price_lower')),
    priceBandMax: toNum(embeddedField(source, 'issue_price_upper')),
    listingPrice: toNum(embeddedField(source, 'listing_price')),
    gmpAmount,
  };
}
