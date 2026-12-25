import { fromIst, monthIndexFromName, toIstParts } from '../services/time';

/** First decimal number in the text ("₹1,112.60 Cr" -> 1112.6, "-" -> null). */
export function parseNumber(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

/** Amount following a rupee sign: "₹ 24 (10.00%)" -> 24, "₹--" -> null. */
export function parseRupeeAmount(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = text.replace(/,/g, '').match(/₹\s*(-?\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

/**
 * Parses a year-less "9-Dec" / "9 Dec" date, choosing the year that puts it closest to `now`
 * (handles Dec→Jan rollovers). Returns the given IST wall-clock time on that day.
 */
export function parseDayMonth(
  text: string | null | undefined,
  now: Date,
  time: { hour: number; minute: number } = { hour: 0, minute: 0 },
): Date | null {
  if (!text) return null;
  const m = text.match(/(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*(?:[\s,-]+(\d{4}))?/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = monthIndexFromName(m[2]!);
  if (!month || day < 1 || day > 31) return null;
  if (m[3]) return fromIst(Number(m[3]), month, day, time.hour, time.minute);
  const { year } = toIstParts(now);
  let best: Date | null = null;
  for (const y of [year - 1, year, year + 1]) {
    const candidate = fromIst(y, month, day, time.hour, time.minute);
    if (!best || Math.abs(candidate.getTime() - now.getTime()) < Math.abs(best.getTime() - now.getTime())) {
      best = candidate;
    }
  }
  return best;
}

/** "7-12-2026" (D-M-YYYY) -> IST date. */
export function parseNumericDate(
  text: string | null | undefined,
  time: { hour: number; minute: number } = { hour: 0, minute: 0 },
): Date | null {
  if (!text) return null;
  const m = text.match(/(\d{1,2})-(\d{1,2})-(\d{4})/);
  if (!m) return null;
  return fromIst(Number(m[3]), Number(m[2]), Number(m[1]), time.hour, time.minute);
}

/** "2026-12-28" (YYYY-MM-DD) -> IST date. */
export function parseIsoDate(
  text: string | null | undefined,
  time: { hour: number; minute: number } = { hour: 0, minute: 0 },
): Date | null {
  if (!text) return null;
  const m = text.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return fromIst(year, month, day, time.hour, time.minute);
}

/** Decodes Cloudflare's `data-cfemail` obfuscation (XOR with the first byte). */
export function decodeCfEmail(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i + 1 < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

/** Replaces every Cloudflare-obfuscated element with its decoded (HTML-escaped) text. */
export function deobfuscateCloudflare(html: string): string {
  return html.replace(
    /<(a|span)\b[^>]*data-cfemail="([0-9a-fA-F]+)"[^>]*>[\s\S]*?<\/\1>/g,
    (_m, _tag, hex: string) => decodeCfEmail(hex).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
  );
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Normalized company name for cross-page matching. */
export function nameKey(value: string): string {
  return slugify(value.replace(/\b(ltd|limited|ipo)\b/gi, ''));
}

/** Telegram deep-link payloads and callback data allow [A-Za-z0-9_-], max 64; keep ids short. */
export function buildIpoId(slug: string, sourceId: string | null): string {
  const base = slugify(slug).replace(/-ipo$/, '').slice(0, 40).replace(/-+$/, '');
  return sourceId ? `${base}-${sourceId}` : base;
}

export function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
