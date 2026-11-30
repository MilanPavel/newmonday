import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { stripContacts } from "./golem/strip.ts";
import { ENDED, type GolemRuns, type RunState } from "./golem/types.ts";
import { evidenceFromRead, mergeRead, storedCv, type CvEvidence } from "./cv.ts";
import { ensurePerson, MAX_CV, PERSON, readProfile, type Profile } from "./profile.ts";

/** What the page hears about a run, one JSON object per server-sent event. */
export type RunOut =
  | { kind: "step"; key: string; title: string; status: string }
  | { kind: "state"; state: RunState; error: string | null }
  | { kind: "result"; profile: Profile; homePlace: string; /** The dated experience and skill rows, the person's own lines kept; empty from a run that gave none. */ experience: CvEvidence }
  | { kind: "error"; message: string };

const text = (v: unknown, what: string, max: number): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new Refused(`${what} must be text`);
  if (v.length > max) throw new Refused(`${what} is longer than ${max} characters`);
  return v;
};

/**
 * Start `intake` on golem for the stored CV or a new one. The original text stays in this database;
 * what goes to golem has the contact details taken out (`stripContacts`). Resolves with golem's run id.
 * Throws `GolemUnavailable` (or golem's own error) when the run could not start; the CV is kept anyway.
 */
export async function startIntake(db: Database, hub: GolemHub, body: unknown, now: Date): Promise<string> {
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const given = text(b["cv"], "the CV", MAX_CV);
  const name = text(b["cvName"], "the CV's file name", 120);
  const wishes = b["wishes"] === undefined ? undefined : text(b["wishes"], "wishes", 4000);
  ensurePerson(db);
  if (given.trim()) db.query("UPDATE people SET cv = ?, cv_name = ?, cv_stored_at = ? WHERE id = ?").run(given, name, now.toISOString(), PERSON);
  if (wishes !== undefined) db.query("UPDATE people SET wishes = ? WHERE id = ?").run(wishes, PERSON);
  const row = db.query("SELECT cv, wishes FROM people WHERE id = ?").get(PERSON) as { cv: string; wishes: string };
  if (!row.cv.trim()) throw new Refused("a CV is needed: paste its text or choose a .txt or .md file");
  const runs = await hub.get();
  const id = await runs.start("intake", { cv: stripContacts(row.cv), wishes: stripContacts(row.wishes) }, { user: personUser(PERSON) });
  db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'intake', ?, 'submitted', ?)").run(id, PERSON, now.toISOString());
  return id;
}

type RunRow = { status: string; error: string | null; result: string | null };

export function runRow(db: Database, id: string): (RunRow & { kind: string }) | null {
  return db.query("SELECT kind, status, error, result FROM runs WHERE golem_run_id = ?").get(id) as (RunRow & { kind: string }) | null;
}

const finish = (db: Database, id: string, status: string, error: string | null, now: Date) =>
  db.query("UPDATE runs SET status = ?, error = ?, finished_at = COALESCE(finished_at, ?) WHERE golem_run_id = ?").run(status, error, now.toISOString(), id);

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Follow one run of ours and say what happens, until it ends. A completed `intake` gives its
 * profile as a `result`; nothing is saved as the person's profile until they confirm it.
 * A run we already hold the result of is answered without golem.
 */
export async function* relayRun(db: Database, hub: GolemHub, id: string, now: () => Date = () => new Date()): AsyncGenerator<RunOut> {
  const row = runRow(db, id);
  if (!row) throw new Refused("no such run", 404);
  if (row.status === "completed" && row.result) {
    const kept = JSON.parse(row.result) as { profile: Profile; homePlace: string; experience?: CvEvidence };
    yield { kind: "state", state: "completed", error: null };
    yield { kind: "result", ...kept, experience: kept.experience ?? { entries: [], skills: [] } };
    return;
  }
  let runs: GolemRuns;
  try {
    runs = await hub.get();
  } catch (e) {
    yield { kind: "error", message: e instanceof GolemUnavailable ? e.message : `golem is not reachable: ${reason(e)}` };
    return;
  }
  try {
    for await (const event of runs.events(id)) {
      if (event.kind === "step") {
        yield event;
        continue;
      }
      yield event;
      db.query("UPDATE runs SET status = ? WHERE golem_run_id = ?").run(event.state, id);
      if (!ENDED.includes(event.state)) continue;
      if (event.state === "completed") {
        const out = (await runs.output(id)) as { profile?: unknown; experience?: unknown } | null;
        const profile = readProfile(out?.profile, false);
        if (!profile) {
          finish(db, id, "failed", "golem returned something that is not a profile", now());
          yield { kind: "error", message: "golem finished, but what it returned is not a profile" };
          return;
        }
        const homePlace = typeof (out?.profile as { home_place?: unknown } | undefined)?.home_place === "string" ? String((out?.profile as { home_place: string }).home_place).trim() : "";
        // What was read now, with the person's own lines kept over it (a correction wins over the CV).
        const experience = mergeRead(evidenceFromRead(out?.experience, profile.skills, now().getFullYear()), storedCv(db));
        db.query("UPDATE runs SET result = ? WHERE golem_run_id = ?").run(JSON.stringify({ profile, homePlace, experience }), id);
        finish(db, id, "completed", null, now());
        db.query("UPDATE people SET cv_read_at = ? WHERE id = ?").run(now().toISOString(), PERSON);
        yield { kind: "result", profile, homePlace, experience };
      } else {
        const message = event.state === "canceled" ? "the run was canceled" : (event.error ?? "golem gave no reason");
        finish(db, id, event.state, message, now());
        yield { kind: "error", message };
      }
      return;
    }
  } catch (e) {
    yield { kind: "error", message: `lost contact with golem: ${reason(e)}` };
  }
}

/** Stop a run of ours. False when it had ended already. */
export async function cancelRun(db: Database, hub: GolemHub, id: string, now: Date): Promise<boolean> {
  if (!runRow(db, id)) throw new Refused("no such run", 404);
  const stopped = await (await hub.get()).cancel(id);
  if (stopped) finish(db, id, "canceled", "the run was canceled", now);
  return stopped;
}
