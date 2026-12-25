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

export interface ParsedGainCommand {
  minGainPct: number;
  filterMode?: FilterMode;
}

/**
 * Parses `/set` / `/setgain` input such as:
 *   "25", "12.5", "25%", "+20%", ">= 15%", "gmp 20%", "20 strict", "15 highlight", "off", "reset".
 * Rejects currency amounts (`₹`, `rs`, `inr`) so rupees aren't confused with percentages.
 */
export function parseGainCommand(raw: string | undefined): ParsedGainCommand | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/₹|\brs\.?\b|\binr\b/i.test(trimmed)) return null;
  if (/^(?:(?:gmp|gain|min)\s+)?(?:off|none|reset|disable|clear)$/i.test(trimmed)) {
    return { minGainPct: 0 };
  }
  const match = trimmed.match(/^(?:(?:gmp|gain|min)\s+)?(?:>=|\+)?\s*(\d+(?:\.\d+)?)\s*%?(?:\s+(strict|highlight))?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0 || value > 1000) return null;
  const minGainPct = Math.round(value * 100) / 100;
  const mode = match[2]?.toUpperCase() as FilterMode | undefined;
  return mode ? { minGainPct, filterMode: mode } : { minGainPct };
}

/** Parses plain `/setgain` numeric input such as "25", "12.5", "25%". Returns null if invalid. */
export function parseGainInput(raw: string | undefined): number | null {
  const parsed = parseGainCommand(raw);
  if (!parsed || parsed.filterMode) return null;
  return parsed.minGainPct;
}
