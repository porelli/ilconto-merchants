// SPDX-License-Identifier: AGPL-3.0-or-later
// Polite HTTP GETs (ADR-0005): one request at a time, a User-Agent that
// names only the project (never a person or an address), and backing off
// when a server says so (HTTP 429 or 503 with Retry-After, Wikidata's
// `maxlag` error).

export const USER_AGENT = 'ilconto-merchants/0.1 (Il Conto merchant packs builder)';

/**
 * The User-Agent: the project's name, and the repository's URL once it is
 * published (MERCHANTS_CONTACT_URL), which Wikimedia's policy asks for and
 * which raises its rate limit for us. Never a person's name or address.
 */
export function userAgent(contact = process.env.MERCHANTS_CONTACT_URL): string {
  return contact !== undefined && /^https:\/\/\S+$/.test(contact)
    ? `ilconto-merchants/0.1 (Il Conto merchant packs builder; ${contact})`
    : USER_AGENT;
}

export interface GetOptions {
  /** How many times to try again after a server asked us to wait. */
  retries?: number;
  /** Waits, in milliseconds; tests make it instant. */
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof globalThis.fetch;
}

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The seconds a Retry-After header asks for (default `fallback`). */
export function retryAfter(header: string | null, fallback: number): number {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) : fallback;
}

/**
 * GETs `url` and returns its body as text. Retries on 429, 503 and network
 * errors after the wait the server names (or 5 s, doubling); fails on any
 * other status.
 */
export async function getText(url: string, options: GetOptions = {}): Promise<{ text: string; headers: Headers }> {
  const { retries = 5, sleep: wait = sleep, fetch: get = globalThis.fetch } = options;
  let delay = 5;
  for (let attempt = 0; ; attempt += 1) {
    let response: Response | undefined;
    let failure: unknown;
    try {
      response = await get(url, { headers: { 'User-Agent': userAgent(), Accept: 'application/json' }, redirect: 'follow' });
    } catch (error) {
      failure = error;
    }
    if (response?.ok) return { text: await response.text(), headers: response.headers };
    const busy = response === undefined || response.status === 429 || response.status === 503;
    if (!busy || attempt >= retries) {
      const why = response ? `HTTP ${response.status}` : String(failure);
      throw new Error(`GET ${url}: ${why}`);
    }
    await wait(retryAfter(response?.headers.get('retry-after') ?? null, delay) * 1000);
    delay *= 2;
  }
}
