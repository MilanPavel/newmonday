import type { Database } from "bun:sqlite";
import { companyKey } from "./placing.ts";

/**
 * Company logos, kept in the app's own database and served from it: the browser never asks a third party.
 * Where one comes from, in order: the URL a feed gives for the company, the logo or the icon of the company's own website
 * (from `company_facts` when that table exists). Fetching is lazy and slow: one request every two seconds, 5 seconds each,
 * at most 200 KB, a picture only (png, jpeg, webp, gif or ico). SVG is never kept: it can carry script.
 */

export const LOGO_GAP_MS = 2000;
export const LOGO_TIMEOUT_MS = 5000;
export const LOGO_MAX_BYTES = 200 * 1024;
/** A company with no logo found is not tried again for this long. */
export const NO_LOGO_DAYS = 30;
const REFILL_MS = 60_000;
const DAY = 86_400_000;

export type LogoFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Remember the logo URL a feed gave for a company (nothing is fetched here). Cheap: writes only when the URL is new. */
export function noteFeedLogo(db: Database, company: string, url: string): void {
  const key = companyKey(company);
  if (!key || !/^https?:\/\//i.test(url) || url.length > 500) return;
  db.query(
    `INSERT INTO company_logos (company_key, feed_url) VALUES (?, ?)
     ON CONFLICT (company_key) DO UPDATE SET feed_url = excluded.feed_url, tried_at = CASE WHEN image IS NULL THEN NULL ELSE tried_at END
     WHERE feed_url <> excluded.feed_url`,
  ).run(key, url);
}

/** The companies (by key) that have a picture stored. */
export function logoKeys(db: Database): Set<string> {
  return new Set((db.query("SELECT company_key AS k FROM company_logos WHERE image IS NOT NULL").all() as { k: string }[]).map((r) => r.k));
}

/** The picture kept for a company, or null. */
export function logoOf(db: Database, key: string): { mime: string; image: Uint8Array } | null {
  const r = db.query("SELECT mime, image FROM company_logos WHERE company_key = ? AND image IS NOT NULL").get(key) as { mime: string; image: Uint8Array } | null;
  return r;
}

/** The kind of picture the first bytes say, or null (SVG, HTML and anything else are not pictures here). */
export function sniff(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x);
  if (b.length < 12) return null;
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x00, 0x00, 0x01, 0x00)) return "image/x-icon";
  return null;
}

/** Only public web addresses: no other scheme, no local or private host. */
export function publicUrl(u: string): URL | null {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const h = url.hostname.toLowerCase();
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.includes(":") || !h.includes(".")) return null;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return null;
  }
  return url;
}

/** The icon links of a page, best first: apple-touch-icon, then icon (a png before an ico), then /favicon.ico. */
export function iconLinks(html: string, base: URL): string[] {
  const found: { href: string; rank: number }[] = [];
  for (const tag of html.slice(0, 100_000).match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (n: string) => new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
    const rel = attr("rel");
    const href = attr("href");
    const r = (rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? "").toLowerCase();
    const h = (href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim();
    if (!h || !/\bicon\b|apple-touch-icon/.test(r)) continue;
    try {
      const abs = new URL(h, base).href;
      found.push({ href: abs, rank: r.includes("apple-touch-icon") ? 0 : /\.ico(\?|$)/i.test(abs) ? 2 : 1 });
    } catch {
      /* a link that is not an address */
    }
  }
  found.sort((a, b) => a.rank - b.rank);
  return [...new Set([...found.map((f) => f.href), new URL("/favicon.ico", base).href])];
}

type Entry = { key: string; company: string };

export type LogoOptions = { db: Database; fetch?: LogoFetch; now?: () => Date; gapMs?: number; sleep?: (ms: number) => Promise<void> };

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The slow queue that fetches logos, one request at a time. */
export class LogoFetcher {
  private queue: Entry[] = [];
  private filled = 0;
  private lastCall = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private doFetch: LogoFetch;
  private now: () => Date;
  private gap: number;
  private sleep: (ms: number) => Promise<void>;

  constructor(private o: LogoOptions) {
    this.doFetch = o.fetch ?? fetch;
    this.now = o.now ?? (() => new Date());
    this.gap = o.gapMs ?? LOGO_GAP_MS;
    this.sleep = o.sleep ?? wait;
  }

  /** Companies that have an open posting with an address or a scored match, with no picture yet and not tried lately. Those with a score come first. */
  pending(): Entry[] {
    const since = new Date(this.now().getTime() - NO_LOGO_DAYS * DAY).toISOString();
    const rows = this.o.db
      .query(
        `SELECT p.company AS company, MAX(CASE WHEN m.score IS NOT NULL THEN 1 ELSE 0 END) AS scored
         FROM postings p LEFT JOIN matches m ON m.posting = p.id
         WHERE p.closed_at IS NULL AND p.company <> '' AND (p.place_how IN ('address', 'office') OR m.score IS NOT NULL)
         GROUP BY p.company ORDER BY scored DESC, MAX(p.id) DESC`,
      )
      .all() as { company: string }[];
    const state = new Map((this.o.db.query("SELECT company_key AS k, image IS NOT NULL AS has, tried_at AS tried FROM company_logos").all() as { k: string; has: number; tried: string | null }[]).map((r) => [r.k, r]));
    const seen = new Set<string>();
    const out: Entry[] = [];
    for (const r of rows) {
      const key = companyKey(r.company);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const s = state.get(key);
      if (s?.has) continue;
      if (s?.tried && s.tried > since) continue;
      out.push({ key, company: r.company });
    }
    return out;
  }

  /** Try the next company. Returns what happened, for a test: "idle" when nothing waits. */
  async step(): Promise<"idle" | "found" | "none"> {
    if (!this.queue.length && this.now().getTime() - this.filled >= REFILL_MS) {
      this.queue = this.pending();
      this.filled = this.now().getTime();
    }
    const next = this.queue.shift();
    if (!next) return "idle";
    return this.fillOne(next.key);
  }

  /** Look for one company's picture now (the slow request gap still holds) and keep what is found, or when none was. */
  async fillOne(key: string): Promise<"found" | "none"> {
    const got = await this.find(key);
    const at = this.now().toISOString();
    if (got) {
      this.o.db
        .query(
          `INSERT INTO company_logos (company_key, mime, image, tried_at, fetched_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (company_key) DO UPDATE SET mime = excluded.mime, image = excluded.image, tried_at = excluded.tried_at, fetched_at = excluded.fetched_at`,
        )
        .run(key, got.mime, got.image, at, at);
      return "found";
    }
    this.o.db.query("INSERT INTO company_logos (company_key, tried_at) VALUES (?, ?) ON CONFLICT (company_key) DO UPDATE SET tried_at = excluded.tried_at").run(key, at);
    return "none";
  }

  private async find(key: string): Promise<{ mime: string; image: Uint8Array } | null> {
    const db = this.o.db;
    const own = db.query("SELECT feed_url AS u FROM company_logos WHERE company_key = ?").get(key) as { u: string } | null;
    const urls: string[] = [];
    if (own?.u) urls.push(own.u);
    let website = "";
    try {
      const f = db.query("SELECT website, logo FROM company_facts WHERE company_key = ?").get(key) as { website?: string | null; logo?: string | null } | null;
      if (f?.logo && /^https?:\/\//i.test(f.logo)) urls.push(f.logo);
      website = f?.website?.trim() ?? "";
    } catch {
      /* no company_facts table here: the feed's URL is all there is */
    }
    for (const u of urls) {
      const got = await this.picture(u);
      if (got) return got;
    }
    const site = website ? publicUrl(/^https?:\/\//i.test(website) ? website : `https://${website}`) : null;
    if (!site) return null;
    const page = await this.get(site.href);
    const base = page ? new URL(page.url || site.href) : site;
    const tried = new Set(urls);
    for (const u of page ? iconLinks(new TextDecoder().decode(page.bytes), base) : [new URL("/favicon.ico", site).href]) {
      if (tried.has(u)) continue;
      tried.add(u);
      const got = await this.picture(u);
      if (got) return got;
    }
    return null;
  }

  private async picture(url: string): Promise<{ mime: string; image: Uint8Array } | null> {
    const r = await this.get(url);
    if (!r || !r.bytes.length) return null;
    const mime = sniff(r.bytes);
    return mime ? { mime, image: r.bytes } : null;
  }

  /** One slow, small request: a public address, up to 3 redirects, 5 seconds, 200 KB. Null on any failure. */
  private async get(url: string): Promise<{ bytes: Uint8Array; url: string } | null> {
    let at = url;
    for (let hop = 0; hop < 4; hop++) {
      const u = publicUrl(at);
      if (!u) return null;
      const lag = this.lastCall + this.gap - Date.now();
      if (lag > 0) await this.sleep(lag);
      this.lastCall = Date.now();
      try {
        const res = await this.doFetch(u.href, { redirect: "manual", signal: AbortSignal.timeout(LOGO_TIMEOUT_MS), headers: { "user-agent": "job-feed-check/0.1", accept: "image/*,text/html;q=0.8" } });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          await res.body?.cancel().catch(() => undefined);
          if (!loc) return null;
          at = new URL(loc, u).href;
          continue;
        }
        if (!res.ok || !res.body) return null;
        const len = Number(res.headers.get("content-length") ?? 0);
        if (len > LOGO_MAX_BYTES) {
          await res.body.cancel().catch(() => undefined);
          return null;
        }
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > LOGO_MAX_BYTES) {
            await reader.cancel().catch(() => undefined);
            return null;
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let o = 0;
        for (const c of chunks) {
          bytes.set(c, o);
          o += c.length;
        }
        return { bytes, url: u.href };
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Start the slow loop: one company at a time, and a long pause when nothing waits. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const loop = async (): Promise<void> => {
      let idle = false;
      try {
        idle = (await this.step()) === "idle";
      } catch {
        idle = true;
      }
      if (this.stopped) return;
      this.timer = setTimeout(() => void loop(), idle ? 30_000 : this.gap);
      this.timer.unref?.();
    };
    this.timer = setTimeout(() => void loop(), 5_000);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The answer of GET /api/logo/:key: the picture with long cache headers, or a quick 404. */
export function serveLogo(db: Database, rawKey: string): Response {
  let key = rawKey;
  try {
    key = decodeURIComponent(rawKey);
  } catch {
    return new Response("no logo", { status: 404 });
  }
  const l = logoOf(db, key);
  if (!l) return new Response("no logo", { status: 404, headers: { "cache-control": "public, max-age=600" } });
  return new Response(l.image as BodyInit, {
    headers: { "content-type": l.mime, "cache-control": "public, max-age=2592000, immutable", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" },
  });
}
