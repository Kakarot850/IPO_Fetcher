export interface FetchTextOptions {
  retries?: number;
  timeoutMs?: number;
  backoffMs?: number;
}

export type FetchText = (url: string, opts?: FetchTextOptions) => Promise<string>;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET with timeout and bounded retries on network errors, 429 and 5xx. */
export const fetchText: FetchText = async (url, opts = {}) => {
  const { retries = 2, timeoutMs = 8000, backoffMs = 400 } = opts;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-IN,en' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return await res.text();
      lastError = new HttpError(res.status, url);
      if (res.status !== 429 && res.status < 500) throw lastError; // permanent
    } catch (err) {
      lastError = err;
      if (err instanceof HttpError && err.status !== 429 && err.status < 500) throw err;
    }
    if (attempt < retries) await sleep(backoffMs * 2 ** attempt);
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
};
