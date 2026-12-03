import type { FilterMode } from '../domain/types';

export interface ThresholdDecision {
  /** Whether the IPO should appear in alerts/digests for this group. */
  include: boolean;
  /** Whether to badge it with 🔥 (meets a positive min_gain_pct). */
  highlight: boolean;
}

/**
 * HIGHLIGHT: everything is included; IPOs meeting min_gain_pct get 🔥.
 * STRICT: IPOs below min_gain_pct (or with unknown GMP) are suppressed.
 * A threshold of 0 or less means "no threshold": nothing is filtered or badged.
 */
export function evaluateThreshold(
  ipo: { gmpPercentage: number | null },
  settings: { minGainPct: number; filterMode: FilterMode },
): ThresholdDecision {
  const threshold = settings.minGainPct;
  if (!(threshold > 0)) return { include: true, highlight: false };
  const pct = ipo.gmpPercentage;
  const meets = pct != null && Number.isFinite(pct) && pct >= threshold;
  return {
    include: settings.filterMode === 'STRICT' ? meets : true,
    highlight: meets,
  };
}

/** Parses `/setgain` input such as "25", "12.5", "25%". Returns null if invalid. */
export function parseGainInput(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/%$/, '').trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0 || value > 1000) return null;
  return Math.round(value * 100) / 100;
}
