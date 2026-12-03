/** Environment access. Read lazily so tests and scripts can import modules without a full env. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function intEnv(name: string, fallback: number): number {
  const n = Number(optionalEnv(name));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
