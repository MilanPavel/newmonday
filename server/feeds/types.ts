/** The feeds newmonday reads. Company feeds are asked once per followed company, board feeds once per run. */
export type FeedId =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "smartrecruiters"
  | "workable"
  | "personio"
  | "remotive"
  | "remoteok"
  | "arbeitnow"
  | "himalayas"
  | "hn";

/** A place a feed states in structured fields (a city and country, or coordinates). */
export type StructuredPlace = { city?: string; cc?: string; lat?: number; lon?: number };

/** Everything a feed says about where a posting is, before we read it. */
export type PlaceInput = {
  /** The free text of the place, as the feed gives it. */
  text: string;
  /** true or false when the feed says; null when it does not (the wording is then read). */
  remote: boolean | null;
  /** Remote scope the feed states: "WORLD", "EU" or a country code. */
  scopeHint?: string[];
  /** Country code the feed states for the posting. */
  ccHint?: string | null;
  structured?: StructuredPlace[];
  /** A street address the feed gives for the posting's office, when it does. */
  address?: string;
  /** More wording that only helps to read who may apply to a remote job (the title of a Workable job). */
  hintText?: string;
};

/** One posting as a feed gives it, in one shape for all feeds. */
export type FeedPosting = {
  feed: FeedId;
  /** The feed's own id for the posting. */
  feedId: string;
  company: string;
  title: string;
  url: string;
  /** YYYY-MM-DD or null. */
  postedAt: string | null;
  place: PlaceInput;
  /** The posting's text as plain text, when the list call already carries it. */
  text?: string;
  /** The company's logo URL, when the feed gives one (Himalayas, Remotive, Remote OK). It is only a source for the server's own copy. */
  logo?: string;
};

export type FetchResult = {
  postings: FeedPosting[];
  /** The feed said 304: nothing changed since the last run, so the postings we hold are still open. */
  notModified?: boolean;
  /** The adapter stopped at its page cap: postings missing from the answer may still be open. */
  truncated?: boolean;
  /** Ads the adapter could not read (no company found in them) and left out. */
  skipped?: number;
};

export type Followed = { name: string; slug: string };

/** How one request ended: the last status (0 when nothing answered), how many times a 429 or 503 made it try again, and the time from the first try to the end. */
export type RequestOutcome = { url: string; status: number; retries: number; ms: number; notModified: boolean };

/** Options of one request. `report` hears how it ended; ingest passes it, so adapters call the client as before. */
export type RequestOptions = { conditional?: boolean; report?: (o: RequestOutcome) => void };

/** What an adapter may do with the network. */
export type Http = {
  getJson(url: string, opts?: RequestOptions): Promise<{ json: unknown } | { notModified: true }>;
  /** The same for a text answer (the XML of Personio), with the same limiter, validators and back-off. */
  getText?(url: string, opts?: RequestOptions): Promise<{ text: string } | { notModified: true }>;
  /** One request to a page, redirects followed, the body not read: its status and where it ended. Throws when nothing answers. */
  /** True when a validator (ETag or Last-Modified) is stored for the url, so a conditional request can end in a 304. */
  known?(url: string): boolean;
  check?(url: string): Promise<{ status: number; url: string }>;
};

/** What a detail call needs to find one posting again. */
export type PostingRef = { feedId: string; source: string; url: string };

export type Adapter = {
  feed: FeedId;
  /** Shown on the Sources screen. */
  name: string;
  group: "boards" | "remote";
  /** The feed answers a conditional request (ETag or Last-Modified), so the hourly read may ask it at no cost. */
  validators?: true;
  /** (company or nothing) → postings: a company feed takes the company, a board feed takes nothing. */
  fetch(company: Followed | undefined, http: Http, opts?: { maxPages?: number }): Promise<FetchResult>;
  /**
   * The posting's text from the feed's own detail call, as the feed gives it (HTML or text; the caller
   * makes it plain). Only for feeds whose list call carries no text. Throws when the call fails.
   */
  detail?(ref: PostingRef, http: Http): Promise<string>;
};

export const COMPANY_FEEDS: FeedId[] = ["greenhouse", "lever", "ashby", "smartrecruiters", "workable", "personio"];
export const BOARD_FEEDS: FeedId[] = ["remotive", "remoteok", "arbeitnow", "himalayas", "hn"];

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
  ) {
    super(`${status} from ${url}`);
  }
}
