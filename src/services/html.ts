/** Escapes text for Telegram `HTML` parse mode (only &, <, > and " are significant). */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Indian digit grouping: 1234567.5 -> "12,34,567.5". */
export function formatIndianNumber(value: number, maxFractionDigits = 2): string {
  const negative = value < 0;
  const fixed = Math.abs(value).toFixed(maxFractionDigits);
  let [intPart = '0', frac = ''] = fixed.split('.');
  frac = frac.replace(/0+$/, '');
  if (intPart.length > 3) {
    const last3 = intPart.slice(-3);
    const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    intPart = `${rest},${last3}`;
  }
  return `${negative ? '-' : ''}${intPart}${frac ? `.${frac}` : ''}`;
}

export function formatRupees(value: number | null | undefined, maxFractionDigits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `₹${formatIndianNumber(value, maxFractionDigits)}`;
}

export function formatPct(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatSignedPct(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : value < 0 ? '-' : ''}${Math.abs(value).toFixed(digits)}%`;
}

export function formatSignedRupees(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '-' : '±';
  return `${sign}₹${formatIndianNumber(Math.abs(value))}`;
}

export function formatMultiple(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2)}x`;
}

export function formatCrore(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `₹${formatIndianNumber(value)} Cr`;
}
