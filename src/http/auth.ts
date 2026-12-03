import { timingSafeEqual } from 'node:crypto';

/** Constant-time string comparison; false for missing values. */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Validates `Authorization: Bearer <secret>`. */
export function isBearerAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const m = header.match(/^Bearer\s+(.+)$/i);
  return safeEqual(m?.[1]?.trim(), secret);
}
