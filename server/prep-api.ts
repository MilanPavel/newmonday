import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { companyBank, debrief, Debriefs, debriefsOf } from "./debrief.ts";
import { advance, beginDrillTurn, drillView, endDrill, latestDrill, markPractised, startDrill, stopDrillTurn } from "./drill.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { addQuestion, ensurePack, ensureUsual, packView, patchPack, PrepBuilder, prepList, printable, removeQuestion, saveSettings, settingsOf, updateQuestion } from "./prep.ts";
import { golemState } from "./golem/state.ts";
import { createStory, deleteStory, listStories, StoryDrafter, story, updateStory } from "./stories.ts";

export type PrepDeps = { db: Database; hub: GolemHub; now: () => Date; prep: PrepBuilder; debriefs: Debriefs; drafter: StoryDrafter; stream: (events: AsyncGenerator<unknown>, onCancel?: () => void) => Response };

const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The API of the prep packs, the story bank, the debriefs and the person's number. Nothing here refuses because golem
 * is away: a pack then waits and says why (`golem` in the answer), and is built when the person asks.
 */
export function prepRoutes(d: PrepDeps): (req: Request, path: string, q: URLSearchParams) => Promise<Response | null> {
  const { db, hub, now, prep, debriefs, drafter } = d;
  const read = async (req: Request): Promise<unknown> => req.json().catch(() => null);
  /** A pack that was just asked to build: 202 while it builds, 200 when it waits for golem or failed at once. */
  const asked = async (id: number, job: { started: Promise<void> }): Promise<Response> => {
    await job.started;
    const pack = packView(db, id, now());
    return json({ pack, ...(await golemState(hub, db)) }, pack.status === "building" ? 202 : 200);
  };
  return async (req, path, q) => {
    const m = /^\/api\/(prep|stories)(?:\/(.*))?$/.exec(path);
    if (!m) return null;
    const rest = (m[2] ?? "").split("/").filter(Boolean);
    const method = req.method;
    try {
      if (m[1] === "stories") return await stories(req, rest, method);
      // /api/prep
      if (rest.length === 0 && method === "GET") return json({ ...prepList(db, now()), ...(await golemState(hub, db)) });
      if (rest[0] === "settings") {
        if (method === "GET") return json({ settings: settingsOf(db) });
        if (method === "PUT" || method === "PATCH") return json({ settings: saveSettings(db, await read(req)) });
      }
      if (rest[0] === "packs") return await packs(req, rest.slice(1), method);
      if (rest[0] === "questions" && /^\d+$/.test(rest[1] ?? "")) {
        const id = Number(rest[1]);
        if (rest.length === 2 && method === "PATCH") return json({ pack: updateQuestion(db, id, await read(req), now()) });
        if (rest.length === 2 && method === "DELETE") return json({ pack: removeQuestion(db, id, now()) });
        if (rest[2] === "practise" && rest.length === 3 && method === "POST") return json({ pack: updateQuestion(db, id, await read(req), now(), true) });
      }
      if (rest[0] === "drills" && /^\d+$/.test(rest[1] ?? "")) return await drills(req, Number(rest[1]), rest[2] ?? "", method);
      if (rest[0] === "debriefs") return await debriefApi(req, rest.slice(1), method, q);
      if (rest[0] === "bank" && method === "GET") {
        const app = q.get("application");
        let company = q.get("company") ?? "";
        if (app !== null) {
          const row = db.query("SELECT p.company FROM applications a JOIN postings p ON p.id = a.posting WHERE a.id = ?").get(Number(app)) as { company: string } | null;
          if (!row) throw new Refused("no such application", 404);
          company = row.company;
        }
        if (!company.trim()) throw new Refused("say which company: ?application=ID or ?company=Name");
        return json({ company, questions: companyBank(db, company) });
      }
      return json({ error: "not found" }, 404);
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      if (err instanceof GolemUnavailable) return json({ error: err.message, golem: false }, 503);
      throw err;
    }
  };

  async function packs(req: Request, rest: string[], method: string): Promise<Response> {
    if (rest.length === 0 && method === "POST") {
      const b = await read(req);
      const body = isObj(b) ? b : {};
      let id: number;
      if (body["usual"] === true) id = ensureUsual(db, now());
      else if (typeof body["application"] === "number" && Number.isInteger(body["application"])) id = ensurePack(db, body["application"], now());
      else throw new Refused("say which card (application) or ask for the usual questions (usual: true)");
      if (prep.building(id)) return json({ pack: packView(db, id, now()), ...(await golemState(hub, db)) }, 202);
      return asked(id, prep.build(id, { reuseResearch: body["reuseResearch"] === true }));
    }
    if (!/^\d+$/.test(rest[0] ?? "")) return json({ error: "not found" }, 404);
    const id = Number(rest[0]);
    packView(db, id, now());
    const sub = rest[1] ?? "";
    if (rest.length === 1 && method === "GET") return json({ pack: packView(db, id, now()) });
    if (rest.length === 1 && method === "PATCH") return json({ pack: patchPack(db, id, await read(req), now()) });
    if (sub === "refresh" && method === "POST") {
      const b = await read(req);
      if (prep.building(id)) return json({ pack: packView(db, id, now()), ...(await golemState(hub, db)) }, 202);
      return asked(id, prep.build(id, { reuseResearch: isObj(b) && b["reuseResearch"] === true }));
    }
    if (sub === "cancel" && method === "POST") return json({ canceled: await prep.cancel(id) });
    if (sub === "events" && method === "GET") return d.stream(
        (async function* () {
          for await (const pack of prep.watch(id)) yield { kind: "pack", pack };
        })(),
      );
    if (sub === "print" && method === "GET") return json({ print: printable(db, id, now()) });
    if (sub === "drill" && method === "GET") return json({ drill: latestDrill(db, id, now()), ...(await golemState(hub, db)) });
    if (sub === "drill" && method === "POST") return json({ drill: startDrill(db, id, await read(req), now()), ...(await golemState(hub, db)) }, 201);
    if (sub === "questions" && method === "POST") return json({ pack: addQuestion(db, id, await read(req), now()) }, 201);
    return json({ error: "method not allowed" }, 405);
  }

  /** One drill: its state, a turn (a stream of the interviewer's reply, then the answer with its feedback), the next question, and the end. */
  async function drills(req: Request, id: number, sub: string, method: string): Promise<Response> {
    if (sub === "" && method === "GET") return json({ drill: drillView(db, id, now()), ...(await golemState(hub, db)) });
    if (method !== "POST") return json({ error: "method not allowed" }, 405);
    if (sub === "turn") {
      const turn = beginDrillTurn(db, hub, id, await read(req), now);
      return d.stream(turn.events(), () => turn.stop());
    }
    if (sub === "next") return json({ drill: advance(db, id, now()) });
    if (sub === "practised") return json({ drill: markPractised(db, id, now()) });
    if (sub === "end") return json({ drill: endDrill(db, id, now()) });
    if (sub === "stop") {
      drillView(db, id, now());
      return json({ stopped: stopDrillTurn(id) });
    }
    return json({ error: "not found" }, 404);
  }

  async function stories(req: Request, rest: string[], method: string): Promise<Response> {
    if (rest.length === 0 && method === "GET") return json({ stories: listStories(db), draft: drafter.view(), ...(await golemState(hub, db)) });
    if (rest.length === 0 && method === "POST") return json({ story: createStory(db, await read(req), now()) }, 201);
    if (rest[0] === "draft" && rest.length === 1) {
      if (method === "GET") return json({ draft: drafter.view() });
      if (method === "POST") return json({ draft: drafter.start(), ...(await golemState(hub, db)) }, 202);
    }
    if (/^\d+$/.test(rest[0] ?? "") && rest.length === 1) {
      const id = Number(rest[0]);
      if (method === "GET") return json({ story: story(db, id) });
      if (method === "PATCH") return json({ story: updateStory(db, id, await read(req), now()) });
      if (method === "DELETE") {
        deleteStory(db, id);
        return json({ stories: listStories(db) });
      }
    }
    return json({ error: "method not allowed" }, 405);
  }

  async function debriefApi(req: Request, rest: string[], method: string, q: URLSearchParams): Promise<Response> {
    if (rest.length === 0 && method === "POST") {
      const made = debriefs.create(await read(req));
      await made.thankYou.started;
      return json({ debrief: debrief(db, made.debrief.id), ...(await golemState(hub, db)) }, 201);
    }
    if (rest.length === 0 && method === "GET") {
      const app = Number(q.get("application"));
      if (!Number.isInteger(app) || app < 1) throw new Refused("say which card: ?application=ID");
      return json({ debriefs: debriefsOf(db, app) });
    }
    if (/^\d+$/.test(rest[0] ?? "")) {
      const id = Number(rest[0]);
      if (rest.length === 1 && method === "GET") return json({ debrief: debrief(db, id) });
      if (rest.length === 1 && method === "PATCH") return json({ debrief: debriefs.update(id, await read(req)) });
      if (rest.length === 1 && method === "DELETE") {
        debriefs.remove(id);
        return json({ ok: true });
      }
      if (rest[1] === "thank-you" && method === "POST") {
        const job = debriefs.draftThankYou(id);
        await job.started;
        return json({ debrief: debrief(db, id), ...(await golemState(hub, db)) }, 202);
      }
    }
    return json({ error: "method not allowed" }, 405);
  }
}
