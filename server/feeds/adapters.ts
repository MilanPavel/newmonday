import { hn } from "./hn.ts";
import { countryCode, remoteScope } from "./places.ts";
import { toPlainText } from "./text.ts";
import { kids, parseXml, textOf } from "./xml.ts";
import { COMPANY_FEEDS, HttpError, type Adapter, type FeedId, type FeedPosting, type Followed, type Http, type PlaceInput } from "./types.ts";

// The raw answers are untrusted JSON: read them through these small helpers, never trust a shape.
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** A date as YYYY-MM-DD: from an ISO string, epoch seconds or epoch milliseconds. */
export function day(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v > 2e10 ? v : v * 1000).toISOString().slice(0, 10);
  const s = str(v);
  return /^\d{4}-\d\d-\d\d/.test(s) ? s.slice(0, 10) : null;
}

const enc = encodeURIComponent;

/** The street line of a postal address a feed gives (Ashby), when it has one. */
const street = (a: Obj): string => str(a.streetAddress).trim();

const post = (feed: FeedId, feedId: string, company: string, title: string, url: string, date: unknown, place: PlaceInput, text = "", logo = ""): FeedPosting | null => {
  if (!feedId || !title.trim() || !url) return null;
  const plain = toPlainText(text);
  const pic = /^https?:\/\//i.test(logo.trim()) && logo.length <= 500 ? logo.trim() : "";
  return { feed, feedId, company: company.trim(), title: title.trim(), url, postedAt: day(date), place, ...(plain ? { text: plain } : {}), ...(pic ? { logo: pic } : {}) };
};

const keep = (xs: (FeedPosting | null)[]): FeedPosting[] => xs.filter((x): x is FeedPosting => x !== null);

/** A company feed needs the company: asking without one is a bug in the caller. */
const need = (c: Followed | undefined): Followed => {
  if (!c) throw new Error("this feed is read per company");
  return c;
};

const greenhouse: Adapter = {
  feed: "greenhouse",
  name: "Greenhouse",
  group: "boards",
  validators: true,
  async fetch(company, http) {
    const c = need(company);
    const r = await http.getJson(`https://boards-api.greenhouse.io/v1/boards/${enc(c.slug)}/jobs`, { conditional: true });
    if ("notModified" in r) return { postings: [], notModified: true };
    return {
      postings: keep(
        arr(obj(r.json).jobs).map((j) => {
          const o = obj(j);
          return post("greenhouse", str(o.id), c.name, str(o.title), str(o.absolute_url), o.first_published ?? o.updated_at, {
            text: str(obj(o.location).name),
            remote: null,
          });
        }),
      ),
    };
  },
  // The list carries no text. The detail call does, as HTML with its angle brackets escaped.
  async detail(ref, http) {
    const r = await http.getJson(`https://boards-api.greenhouse.io/v1/boards/${enc(ref.source)}/jobs/${enc(ref.feedId)}`);
    if ("notModified" in r) return "";
    return str(obj(r.json).content);
  },
};

/** Text parts that are there, joined with blank lines. */
const parts = (xs: unknown[]): string => xs.map(str).filter((x) => x.trim()).join("\n\n");

const lever: Adapter = {
  feed: "lever",
  name: "Lever",
  group: "boards",
  validators: true,
  async fetch(company, http) {
    const c = need(company);
    const r = await http.getJson(`https://api.lever.co/v0/postings/${enc(c.slug)}?mode=json`, { conditional: true });
    if ("notModified" in r) return { postings: [], notModified: true };
    const list = arr(r.json);
    if (!Array.isArray(r.json)) throw new Error("not a Lever postings list");
    return {
      postings: keep(
        list.map((j) => {
          const o = obj(j);
          const cat = obj(o.categories);
          const all = arr(cat.allLocations).map(str).filter(Boolean);
          const wt = str(o.workplaceType);
          // The list already carries the text: the opening, the lists (duties, requirements) and the closing.
          const lists = arr(o.lists).map((l) => `${str(obj(l).text)}${str(obj(l).content)}`);
          const text = parts([o.descriptionPlain ?? o.description, ...lists, o.additionalPlain ?? o.additional]);
          return post(
            "lever", str(o.id), c.name, str(o.text), str(o.hostedUrl), o.createdAt,
            {
              text: all.length ? all.join("; ") : str(cat.location),
              remote: wt === "remote" ? true : wt === "" || wt === "unspecified" ? null : false,
              ccHint: str(o.country).toUpperCase() || null,
            },
            text,
          );
        }),
      ),
    };
  },
};

const ashby: Adapter = {
  feed: "ashby",
  name: "Ashby",
  group: "boards",
  validators: true,
  async fetch(company, http) {
    const c = need(company);
    const r = await http.getJson(`https://api.ashbyhq.com/posting-api/job-board/${enc(c.slug)}`, { conditional: true });
    if ("notModified" in r) return { postings: [], notModified: true };
    return {
      postings: keep(
        arr(obj(r.json).jobs).map((j) => {
          const o = obj(j);
          if (o.isListed === false) return null;
          const second = arr(o.secondaryLocations).map((x) => str(obj(x).location));
          const country = str(obj(obj(o.address).postalAddress).addressCountry);
          const wt = str(o.workplaceType);
          return post(
            "ashby", str(o.id), c.name, str(o.title), str(o.jobUrl), o.publishedAt,
            {
              text: [str(o.location), ...second].filter(Boolean).join("; "),
              remote: wt === "Remote" ? true : wt === "Hybrid" || wt === "OnSite" ? false : o.isRemote === true ? true : null,
              ccHint: countryCode(country),
              address: street(obj(obj(o.address).postalAddress)),
            },
            str(o.descriptionPlain) || str(o.descriptionHtml),
          );
        }),
      ),
    };
  },
};

/** SmartRecruiters lists every posting of a big company: read at most this many pages of 100. */
const SR_PAGES = 5;

const smartrecruiters: Adapter = {
  feed: "smartrecruiters",
  name: "SmartRecruiters",
  group: "boards",
  async fetch(company, http, opts) {
    const c = need(company);
    const pages = opts?.maxPages ?? SR_PAGES;
    const out: FeedPosting[] = [];
    let offset = 0;
    let total = 0;
    let n = 0;
    do {
      const r = await http.getJson(`https://api.smartrecruiters.com/v1/companies/${enc(c.slug)}/postings?limit=100&offset=${offset}`);
      if ("notModified" in r) return { postings: [] };
      const d = obj(r.json);
      total = num(d.totalFound) ?? 0;
      const content = arr(d.content);
      for (const j of content) {
        const o = obj(j);
        const lo = obj(o.location);
        const cc = str(lo.country).toUpperCase();
        const lat = num(lo.latitude);
        const lon = num(lo.longitude);
        const p = post("smartrecruiters", str(o.id), str(obj(o.company).name) || c.name, str(o.name), `https://jobs.smartrecruiters.com/${enc(c.slug)}/${str(o.id)}`, o.releasedDate, {
          text: str(lo.fullLocation) || [str(lo.city), cc].filter(Boolean).join(", "),
          remote: lo.remote === true ? true : false,
          scopeHint: lo.remote === true && cc ? [cc] : [],
          ccHint: cc || null,
          structured: [{ city: str(lo.city) || undefined, cc, lat, lon }],
          address: str(lo.address),
        });
        if (p) out.push(p);
      }
      offset += 100;
      n++;
      if (!content.length) break;
    } while (offset < total && n < pages);
    return { postings: out, truncated: offset < total };
  },
  // The list carries no text. The posting's own call has the ad in sections, each with a title and HTML.
  async detail(ref, http) {
    const r = await http.getJson(`https://api.smartrecruiters.com/v1/companies/${enc(ref.source)}/postings/${enc(ref.feedId)}`);
    if ("notModified" in r) return "";
    const sections = obj(obj(obj(r.json).jobAd).sections);
    return parts(["companyDescription", "jobDescription", "qualifications", "additionalInformation"].map((k) => str(obj(sections[k]).text)));
  },
};

const workable: Adapter = {
  feed: "workable",
  name: "Workable",
  group: "boards",
  validators: true,
  async fetch(company, http) {
    const c = need(company);
    const r = await http.getJson(`https://apply.workable.com/api/v1/widget/accounts/${enc(c.slug)}`, { conditional: true });
    if ("notModified" in r) return { postings: [], notModified: true };
    const d = obj(r.json);
    if (!Array.isArray(d.jobs)) throw new Error("not a Workable account");
    return {
      postings: keep(
        arr(d.jobs).map((j) => {
          const o = obj(j);
          const remote = o.telecommuting === true;
          const structured = arr(o.locations)
            .map(obj)
            .filter((l) => l.hidden !== true)
            .map((l) => ({ city: str(l.city) || undefined, cc: str(l.countryCode) }));
          return post("workable", str(o.shortcode), str(d.name) || c.name, str(o.title), str(o.url), o.published_on, {
            text: [str(o.city), str(o.country)].filter(Boolean).join(", "),
            remote,
            structured,
            hintText: remote ? str(o.title) : undefined,
          });
        }),
      ),
    };
  },
  // The list carries no text. The same widget call with `details=true` adds each job's description.
  async detail(ref, http) {
    const r = await http.getJson(`https://apply.workable.com/api/v1/widget/accounts/${enc(ref.source)}?details=true`);
    if ("notModified" in r) return "";
    const job = arr(obj(r.json).jobs).map(obj).find((j) => str(j.shortcode) === ref.feedId);
    return job ? str(job.description) : "";
  },
};

/** Personio's public feed is XML, on `.com` for most accounts and on `.de` for older ones. It has no salary field we use. */
const PERSONIO_DOMAINS = ["com", "de"];

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const personio: Adapter = {
  feed: "personio",
  name: "Personio",
  group: "boards",
  validators: true,
  async fetch(company, http) {
    const c = need(company);
    if (!http.getText) throw new Error("this feed needs a text request");
    let first: unknown;
    let last: unknown;
    for (const tld of PERSONIO_DOMAINS) {
      const base = `https://${enc(c.slug)}.jobs.personio.${tld}`;
      let r: Awaited<ReturnType<NonNullable<Http["getText"]>>>;
      try {
        r = await http.getText(`${base}/xml`, { conditional: true });
      } catch (e) {
        // Not on this domain: try the next. Any other failure is kept, and told if no domain answers.
        if (!(e instanceof HttpError && e.status === 404)) first ??= e;
        last = e;
        continue;
      }
      if ("notModified" in r) return { postings: [], notModified: true };
      const root = parseXml(r.text);
      if (root.name !== "workzag-jobs") throw new Error("not a Personio feed");
      return {
        postings: keep(
          kids(root, "position").map((o) => {
            const id = textOf(o, "id");
            const offices = [textOf(o, "office"), ...kids(o.children.find((x) => x.name === "additionalOffices"), "office").map((x) => x.text.trim())].filter(Boolean);
            const facts = [
              ["Department", textOf(o, "department")],
              ["Schedule", textOf(o, "schedule")],
              ["Employment", textOf(o, "employmentType")],
              ["Seniority", textOf(o, "seniority")],
            ]
              .filter(([, v]) => v)
              .map(([k, v]) => `<p>${k}: ${escapeHtml(v as string)}</p>`);
            const sections = kids(o.children.find((x) => x.name === "jobDescriptions"), "jobDescription").map((d) => `<h2>${escapeHtml(textOf(d, "name"))}</h2>${textOf(d, "value")}`);
            return post("personio", id, c.name, textOf(o, "name"), `${base}/job/${enc(id)}`, textOf(o, "createdAt"), { text: [...new Set(offices)].join("; "), remote: null }, [...facts, ...sections].join(""));
          }),
        ),
      };
    }
    throw first ?? last;
  },
};

const remotive: Adapter = {
  feed: "remotive",
  name: "Remotive",
  group: "remote",
  validators: true,
  async fetch(_c, http) {
    const r = await http.getJson("https://remotive.com/api/remote-jobs", { conditional: true });
    if ("notModified" in r) return { postings: [], notModified: true };
    return {
      postings: keep(
        arr(obj(r.json).jobs).map((j) => {
          const o = obj(j);
          return post("remotive", str(o.id), str(o.company_name), str(o.title), str(o.url), o.publication_date, { text: str(o.candidate_required_location), remote: true }, str(o.description), str(o.company_logo_url) || str(o.company_logo));
        }),
      ),
    };
  },
};

const remoteok: Adapter = {
  feed: "remoteok",
  name: "Remote OK",
  group: "remote",
  validators: true,
  async fetch(_c, http) {
    const r = await http.getJson("https://remoteok.com/api", { conditional: true });
    if ("notModified" in r) return { postings: [], notModified: true };
    if (!Array.isArray(r.json)) throw new Error("not a Remote OK list");
    // The first element is the legal notice, not a posting.
    return {
      postings: keep(
        r.json.slice(1).map((j) => {
          const o = obj(j);
          return post("remoteok", str(o.id), str(o.company), str(o.position), str(o.url) || str(o.apply_url), o.date, { text: str(o.location), remote: true }, str(o.description), str(o.company_logo) || str(o.logo));
        }),
      ),
    };
  },
};

/** The board feeds with pages stop here, so a run stays polite. */
export const DEFAULT_BOARD_PAGES = { arbeitnow: 10, himalayas: 15 };

const arbeitnow: Adapter = {
  feed: "arbeitnow",
  name: "Arbeitnow",
  group: "remote",
  async fetch(_c, http, opts) {
    const cap = opts?.maxPages ?? DEFAULT_BOARD_PAGES.arbeitnow;
    const out: FeedPosting[] = [];
    let next: string | null = "https://www.arbeitnow.com/api/job-board-api?page=1";
    let n = 0;
    while (next && n < cap) {
      const r: Awaited<ReturnType<Http["getJson"]>> = await http.getJson(next);
      if ("notModified" in r) break;
      const d = obj(r.json);
      for (const j of arr(d.data)) {
        const o = obj(j);
        const remote = o.remote === true;
        const p = post(
          "arbeitnow", str(o.slug), str(o.company_name), str(o.title), str(o.url), o.created_at,
          {
            text: str(o.location),
            remote,
            // A German board: a posting that is not remote is in Germany unless its place says more.
            ccHint: remote ? null : "DE",
          },
          str(o.description),
        );
        if (p) out.push(p);
      }
      next = str(obj(d.links).next) || null;
      n++;
    }
    return { postings: out, truncated: next !== null };
  },
};

const himalayas: Adapter = {
  feed: "himalayas",
  name: "Himalayas",
  group: "remote",
  async fetch(_c, http, opts) {
    const cap = opts?.maxPages ?? DEFAULT_BOARD_PAGES.himalayas;
    const out: FeedPosting[] = [];
    let cursor = "";
    let n = 0;
    // Cursor paging: the feed's own advice, offsets are going away. 20 postings a page, newest first.
    while (n < cap) {
      const r: Awaited<ReturnType<Http["getJson"]>> = await http.getJson(`https://himalayas.app/jobs/api?limit=20${cursor ? `&cursor=${enc(cursor)}` : ""}`);
      if ("notModified" in r) break;
      const d = obj(r.json);
      for (const j of arr(d.jobs)) {
        const o = obj(j);
        const lr = arr(o.locationRestrictions).map(str).filter(Boolean);
        const url = str(o.guid) || str(o.applicationLink);
        const p = post(
          "himalayas", url, str(o.companyName), str(o.title), url, o.pubDate,
          {
            text: lr.join(", "),
            remote: true,
            scopeHint: lr.length ? [] : ["WORLD"],
          },
          str(o.description) || str(o.excerpt),
          str(o.companyLogo),
        );
        if (p) out.push(p);
      }
      cursor = str(d.nextCursor);
      n++;
      if (!cursor) break;
    }
    return { postings: out, truncated: cursor !== "" };
  },
};

export const ADAPTERS: Adapter[] = [greenhouse, lever, ashby, smartrecruiters, workable, personio, remotive, remoteok, arbeitnow, himalayas, hn];

export const adapterOf = (feed: FeedId): Adapter => {
  const a = ADAPTERS.find((x) => x.feed === feed);
  if (!a) throw new Error(`no adapter for ${feed}`);
  return a;
};

export const isCompanyFeed = (feed: FeedId): boolean => COMPANY_FEEDS.includes(feed);

/** The wording of a posting that helps read who may apply, merged into the stored scope hint. */
export function scopeHintOf(place: PlaceInput): string[] {
  return [...new Set([...(place.scopeHint ?? []), ...(place.hintText ? remoteScope(place.hintText) : [])])];
}
