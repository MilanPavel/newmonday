import type { Clock } from "./placeBackground.ts";

/**
 * The pace of outside requests, per site (22.32.2). Before, one wait was shared by every request: asking six hiring systems one after the other
 * took six gaps. Now each site has its own gap, so requests to different sites go side by side, and no site gets more than one request per gap.
 * Callers that arrive together are put in line per site: a place in the line is taken at once (no await in between), so two callers never get the same slot.
 */

/** The site a web address belongs to: "greenhouse.io" for "boards-api.greenhouse.io", "personio.de" for "acme.jobs.personio.de", "example.co.uk" for "careers.example.co.uk". */
export function siteOf(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
  const p = host.split(".").filter(Boolean);
  if (p.length <= 2) return p.join(".");
  const second = p[p.length - 2] as string;
  const take = second.length <= 3 && (p[p.length - 1] as string).length === 2 ? 3 : 2;
  return p.slice(-take).join(".");
}

export type Pacer = { wait: (url: string) => Promise<void> };

export function createPacer(clock: Clock, gapMs: number): Pacer {
  const free = new Map<string, number>();
  return {
    async wait(url) {
      const site = siteOf(url);
      const at = Math.max(clock.now(), free.get(site) ?? -Infinity);
      free.set(site, at + gapMs);
      const wait = at - clock.now();
      if (wait > 0) await clock.sleep(wait);
    },
  };
}
