import { HttpError, type Http, type RequestOptions } from "./types.ts";

/** A generic agent string: it names no person and no product beyond the kind of job. */
export const USER_AGENT = "job-feed-check/0.1";

/** Where ETag and Last-Modified values live between runs. */
export type ValidatorStore = {
  get(url: string): { etag?: string | null; lastModified?: string | null } | undefined;
  set(url: string, v: { etag?: string | null; lastModified?: string | null }): void;
};

export type HttpOptions = {
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** At most this many requests at once, across all feeds. */
  concurrency?: number;
  timeoutMs?: number;
  /** The link check has its own, shorter timeout. */
  checkTimeoutMs?: number;
  /** How many times a 429 or 503 is tried again. */
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
  validators?: ValidatorStore;
  userAgent?: string;
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polite fetching: one generic User-Agent, a request limit, a timeout, conditional requests, back off on 429. */
export function createHttp(o: HttpOptions = {}): Http {
  const doFetch = o.fetch ?? fetch;
  const max = o.concurrency ?? 4;
  const timeoutMs = o.timeoutMs ?? 30_000;
  const retries = o.retries ?? 3;
  const sleep = o.sleep ?? wait;
  let active = 0;
  const queue: (() => void)[] = [];

  const acquire = async () => {
    if (active >= max) await new Promise<void>((r) => queue.push(r));
    active++;
  };
  const release = () => {
    active--;
    queue.shift()?.();
  };

  const once = async (url: string, headers: Record<string, string>, ms = timeoutMs): Promise<Response> => {
    await acquire();
    try {
      return await doFetch(url, { headers, signal: AbortSignal.timeout(ms) });
    } finally {
      release();
    }
  };

  /** One polite GET: validators sent and kept when asked, 429 and 503 tried again, other errors thrown. */
  const get = async (url: string, accept: string, opts?: RequestOptions): Promise<{ res: Response } | { notModified: true }> => {
    const began = performance.now();
    const out = { url, status: 0, retries: 0, notModified: false };
    try {
      return await tries(url, accept, opts, out);
    } finally {
      opts?.report?.({ ...out, ms: Math.round(performance.now() - began) });
    }
  };

  const tries = async (url: string, accept: string, opts: RequestOptions | undefined, out: { status: number; retries: number; notModified: boolean }): Promise<{ res: Response } | { notModified: true }> => {
    const headers: Record<string, string> = { "User-Agent": o.userAgent ?? USER_AGENT, Accept: accept };
    const known = opts?.conditional ? o.validators?.get(url) : undefined;
    if (known?.etag) headers["If-None-Match"] = known.etag;
    if (known?.lastModified) headers["If-Modified-Since"] = known.lastModified;
    for (let attempt = 0; ; attempt++) {
      const res = await once(url, headers);
      out.status = res.status;
      if (res.status === 304) {
        out.notModified = true;
        return { notModified: true };
      }
      if ((res.status === 429 || res.status === 503) && attempt < retries) {
        out.retries++;
        // Honour Retry-After, else back off 2s, 4s, 8s; never wait more than a minute.
        const after = Number(res.headers.get("retry-after"));
        await res.body?.cancel();
        await sleep(Math.min(60_000, Number.isFinite(after) && after > 0 ? after * 1000 : 2000 * 2 ** attempt));
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new HttpError(res.status, url);
      }
      if (opts?.conditional && o.validators) {
        const etag = res.headers.get("etag");
        const lastModified = res.headers.get("last-modified");
        if (etag || lastModified) o.validators.set(url, { etag, lastModified });
      }
      return { res };
    }
  };

  return {
    known: (url) => Boolean(o.validators?.get(url)?.etag || o.validators?.get(url)?.lastModified),
    async check(url) {
      const res = await once(url, { "User-Agent": o.userAgent ?? USER_AGENT, Accept: "text/html,application/json;q=0.9,*/*;q=0.5" }, o.checkTimeoutMs ?? 5000);
      await res.body?.cancel();
      return { status: res.status, url: res.url || url };
    },
    getJson: async (url, opts) => {
      const r = await get(url, "application/json", opts);
      return "notModified" in r ? r : { json: await r.res.json() };
    },
    getText: async (url, opts) => {
      const r = await get(url, "application/xml, text/xml;q=0.9, */*;q=0.5", opts);
      return "notModified" in r ? r : { text: await r.res.text() };
    },
  };
}
