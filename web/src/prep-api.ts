/** The client of the interview prep API: the list, the packs, the story bank, the debriefs and the person's number. */
import { ApiError, type Interview } from "./api.ts";

export type { Interview };

export type GolemState = { available: boolean; reason: string | null };

export type PackStatus = "waiting" | "building" | "ready" | "failed" | "canceled";
export type QState = "new" | "thin" | "ok" | "strong";
export type Source = { n: number; url: string; title: string; date: string };
export type Why = { kind: string; text: string; sources: number[] };
export type Question = { id: number; text: string; rank: number; why: Why[]; addedBy: "golem" | "you"; practised: number; state: QState; lastPractised: string | null };
export type ReadyItem = { key: "company" | "process" | "questions" | "stories" | "gaps" | "ask" | "money"; state: "ok" | "half" | "no"; label: string; done: number; total: number };
export type StoryRef = { id: number; title: string; number: string };
export type Pack = {
  id: number;
  kind: "posting" | "usual";
  status: PackStatus;
  error: string | null;
  application: number | null;
  posting: number | null;
  title: string;
  company: string;
  round: number;
  interview: Interview | null;
  daysTo: number | null;
  steps: { key: string; title: string; status: string }[];
  builtAt: string | null;
  missing: { part: "research" | "stories"; reason: string }[];
  sources: Source[];
  facts: { text: string; sources: number[] }[];
  process: { name: string; detail: string; origin: "their page" | "your notes"; sources: number[] }[];
  questions: Question[];
  gaps: { gap: string; say: string; study: string[]; askBack: string; done: boolean }[];
  stories: { ask: string; story: StoryRef | null; note: string; by: "golem" | "you" }[];
  askThem: string[];
  money: { lines: { kind: "posting" | "public" | "say"; text: string; source: number | null }[]; floorSet: boolean };
  notes: string;
  debriefs: { id: number; round: number; heldOn: string | null }[];
  ready: { items: ReadyItem[]; percent: number };
};
export type PackSummary = { id: number; status: PackStatus; percent: number; builtAt: string | null; missing: number };
export type Settings = { floor: number | null; floorSet: boolean; cap: number };
export type PrepList = {
  today: string;
  upcoming: { application: number; posting: number; title: string; company: string; stage: string; interview: Interview; daysTo: number; pack: PackSummary | null }[];
  undated: { application: number; posting: number; title: string; company: string; stage: string; since: string }[];
  usual: PackSummary | null;
  stories: number;
  settings: Settings;
  golem: GolemState;
};
export type Story = { id: number; title: string; situation: string; task: string; action: string; result: string; number: string; draftedBy: "golem" | "you"; createdAt: string; updatedAt: string };
export type StoryDraft = { state: "idle" | "running" | "done" | "failed"; error: string | null; added: number; startedAt: string | null };
export type ThankYou = { status: "none" | "waiting" | "writing" | "ready" | "failed"; subject: string; body: string; error: string | null };
export type Debrief = { id: number; application: number | null; company: string; title: string; round: number; kind: string; heldOn: string | null; body: string; questions: string[]; thankYou: ThankYou; createdAt: string };
export type PrintView = {
  title: string;
  company: string;
  round: number;
  interview: Interview | null;
  partial: string[];
  facts: { text: string; sources: number[] }[];
  process: { name: string; detail: string }[];
  questions: { text: string; why: string }[];
  stories: { ask: string; story: string | null }[];
  gaps: { gap: string; say: string; askBack: string }[];
  askThem: string[];
  money: string[];
  sources: { n: number; title: string; url: string }[];
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

async function call<T>(method: string, url: string, body?: unknown, ok: (v: Record<string, unknown>) => boolean = () => true): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  } catch {
    throw new ApiError("the newmonday server did not answer");
  }
  const answer: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(isObj(answer) && typeof answer["error"] === "string" ? answer["error"] : `${url}: ${res.status}`, isObj(answer) && answer["golem"] === false ? false : null);
  if (!isObj(answer) || !ok(answer)) throw new ApiError(`${url}: not the answer expected`);
  return answer as T;
}

const has = (k: string) => (v: Record<string, unknown>) => k in v;

export const fetchPrepList = () => call<PrepList>("GET", "/api/prep", undefined, (v) => Array.isArray(v["upcoming"]) && Array.isArray(v["undated"]) && isObj(v["settings"]));
export const fetchPack = async (id: number) => (await call<{ pack: Pack }>("GET", `/api/prep/packs/${id}`, undefined, (v) => isObj(v["pack"]) && Array.isArray((v["pack"] as Record<string, unknown>)["questions"]))).pack;

/** What asking for a build answered: the pack as it stands, and whether golem is there. */
export type Asked = { pack: Pack; golem: GolemState };
export const buildPack = (target: { application: number } | { usual: true }) => call<Asked>("POST", "/api/prep/packs", target, has("pack"));
export const refreshPack = (id: number, reuseResearch = false) => call<Asked>("POST", `/api/prep/packs/${id}/refresh`, { reuseResearch }, has("pack"));
export const cancelPack = (id: number) => call<{ canceled: boolean }>("POST", `/api/prep/packs/${id}/cancel`);
export const patchPack = async (id: number, patch: { notes?: string; gapsDone?: string[]; storyMap?: { ask: string; story: number | null }[] }) => (await call<{ pack: Pack }>("PATCH", `/api/prep/packs/${id}`, patch, has("pack"))).pack;
export const addQuestion = async (pack: number, text: string) => (await call<{ pack: Pack }>("POST", `/api/prep/packs/${pack}/questions`, { text }, has("pack"))).pack;
export const practiseQuestion = async (id: number) => (await call<{ pack: Pack }>("POST", `/api/prep/questions/${id}/practise`, {}, has("pack"))).pack;
export const setQuestion = async (id: number, set: { practised?: number; state?: QState }) => (await call<{ pack: Pack }>("PATCH", `/api/prep/questions/${id}`, set, has("pack"))).pack;
export const removeQuestion = async (id: number) => (await call<{ pack: Pack }>("DELETE", `/api/prep/questions/${id}`, undefined, has("pack"))).pack;
export const fetchPrint = async (id: number) => (await call<{ print: PrintView }>("GET", `/api/prep/packs/${id}/print`, undefined, has("print"))).print;
export const saveFloor = async (floor: number | null) => (await call<{ settings: Settings }>("PUT", "/api/prep/settings", { floor }, has("settings"))).settings;

/** Follow a pack while it builds: a snapshot now and after each change, until it stops being built or `signal` aborts. */
export async function followPack(id: number, on: (pack: Pack) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`/api/prep/packs/${id}/events`, { signal });
  if (!res.ok || !res.body) throw new ApiError(`the pack's events: ${res.status}`);
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as { kind: string; pack?: Pack };
    if (out.kind === "pack" && out.pack) on(out.pack);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decode.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    blocks.forEach(take);
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
}

// ---- the story bank ----------------------------------------------------------------------------------------------------

export type StoryFields = { title: string; situation: string; task: string; action: string; result: string; number: string };
export const fetchStories = () => call<{ stories: Story[]; draft: StoryDraft; golem: GolemState }>("GET", "/api/stories", undefined, (v) => Array.isArray(v["stories"]));
export const createStory = async (s: StoryFields) => (await call<{ story: Story }>("POST", "/api/stories", s, has("story"))).story;
export const updateStory = async (id: number, s: StoryFields) => (await call<{ story: Story }>("PATCH", `/api/stories/${id}`, s, has("story"))).story;
export const deleteStory = async (id: number) => (await call<{ stories: Story[] }>("DELETE", `/api/stories/${id}`, undefined, (v) => Array.isArray(v["stories"]))).stories;
export const startStoryDraft = () => call<{ draft: StoryDraft; golem: GolemState }>("POST", "/api/stories/draft", {}, has("draft"));
export const fetchStoryDraft = async () => (await call<{ draft: StoryDraft }>("GET", "/api/stories/draft", undefined, has("draft"))).draft;

// ---- debriefs ----------------------------------------------------------------------------------------------------------

export type DebriefNew = { application: number; body: string; questions: string; round: number; heldOn: string | null; nextStep?: string; nextDate?: string | null };
export const fetchDebriefs = async (application: number) => (await call<{ debriefs: Debrief[] }>("GET", `/api/prep/debriefs?application=${application}`, undefined, (v) => Array.isArray(v["debriefs"]))).debriefs;
export const fetchDebrief = async (id: number) => (await call<{ debrief: Debrief }>("GET", `/api/prep/debriefs/${id}`, undefined, has("debrief"))).debrief;
export const createDebrief = (d: DebriefNew) => call<{ debrief: Debrief; golem: GolemState }>("POST", "/api/prep/debriefs", d, has("debrief"));
export const draftThankYou = (id: number) => call<{ debrief: Debrief; golem: GolemState }>("POST", `/api/prep/debriefs/${id}/thank-you`, {}, has("debrief"));
export const saveThankYou = async (id: number, subject: string, body: string) => (await call<{ debrief: Debrief }>("PATCH", `/api/prep/debriefs/${id}`, { thankYouSubject: subject, thankYou: body }, has("debrief"))).debrief;
export const deleteDebrief = (id: number) => call<{ ok: boolean }>("DELETE", `/api/prep/debriefs/${id}`);
