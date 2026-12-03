/**
 * Parsers for InvestorGain report pages (server-rendered HTML tables):
 *  - Live IPO GMP:        /report/live-ipo-gmp/331/          (price, lot, size, dates, GMP, total sub)
 *  - Live subscription:   /report/ipo-subscription-live/333/ (QIB / NII / RII / total)
 *  - Per-IPO GMP page:    /gmp/<slug>/<id>/                  (registrar, lower price band, allotment link)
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

function findTable(root: HTMLElement, requiredHeader: string): HTMLElement | null {
  const byId = root.querySelector('#reportTable');
  if (byId) return byId;
  return (
    root.querySelectorAll('table').find((t) => t.querySelectorAll('thead th').some((th) => normLabel(th.text) === requiredHeader)) ??
    null
  );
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
  const listed = fullText.match(/L@\s*₹?\s*(\d+(?:\.\d+)?)/);
  const listingPrice = listed ? Number(listed[1]) : null;
  if (listingPrice != null) statusHint = 'LISTED';

  return {
    companyName,
    href,
    slug: hrefMatch?.[1] ?? null,
    sourceId: hrefMatch?.[2] ?? null,
    isMainboard,
    isSme,
    statusHint,
    listingPrice,
  };
}

export interface GmpTableResult {
  ipos: ScrapedIpo[];
  skippedSme: number;
  skippedUnknown: number;
}

/** Parses the live GMP report into Mainboard-only records. */
export function parseGmpTable(rawHtml: string, now: Date): GmpTableResult {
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
      sourceUrl: info.href ? new URL(info.href, INVESTORGAIN_BASE).toString() : null,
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
}

/** Reads a field from the JSON embedded (escaped or not) in the Next.js page payload. */
function embeddedField(html: string, field: string): string | null {
  const re = new RegExp(`\\\\?"${field}\\\\?"\\s*:\\s*\\\\?"([^"\\\\]*)\\\\?"`);
  const m = html.match(re);
  const value = m?.[1]?.trim();
  return value ? value : null;
}

/** Parses an IPO's detail page for registrar info and the full price band. */
export function parseDetailPage(html: string): DetailInfo {
  let registrarName = embeddedField(html, 'registrar_name');
  if (!registrarName) {
    const m = html.match(/([A-Z][\w .&()-]{3,80}?)\s*(?:<\/a>)?\s*is the registrar of the issue/);
    registrarName = m?.[1] ? cleanText(m[1].replace(/<[^>]+>/g, '')) : null;
  }
  const allotmentUrl = embeddedField(html, 'ipo_allotment_url');
  const toNum = (v: string | null) => {
    const n = parseNumber(v);
    return n != null && n > 0 ? n : null;
  };
  return {
    registrarName,
    registrarUrl: allotmentUrl && /^https?:\/\//.test(allotmentUrl) ? allotmentUrl : registrarAllotmentUrl(registrarName),
    priceBandMin: toNum(embeddedField(html, 'issue_price_lower')),
    priceBandMax: toNum(embeddedField(html, 'issue_price_upper')),
    listingPrice: toNum(embeddedField(html, 'listing_price')),
  };
}
