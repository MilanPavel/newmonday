import { readFileSync } from "node:fs";
import { httpRuns } from "./http.ts";
import { connectRuns } from "./socket.ts";
import type { GolemRuns } from "./types.ts";

/** The id the app sends golem for a person: the row's id as a string. Never a name or an email. */
export const personUser = (id: number): string => `person-${id}`;

export type Env = Record<string, string | undefined>;

export type Choice = { mode: "socket" } | { mode: "http"; url: string; key: string };

/**
 * The one place that picks socket or HTTP. `GOLEM_URL` selects HTTP and then needs a key, from
 * `GOLEM_KEY` or from the file `GOLEM_KEY_FILE` names. Without `GOLEM_URL` the socket is used.
 */
export function chooseGolem(env: Env): Choice {
  const url = env["GOLEM_URL"]?.trim();
  if (!url) return { mode: "socket" };
  if (!/^https?:\/\/[^/]/.test(url)) throw new Error("GOLEM_URL must be an http:// or https:// address");
  const file = env["GOLEM_KEY_FILE"]?.trim();
  let key = env["GOLEM_KEY"]?.trim();
  if (!key && file) {
    try {
      key = readFileSync(file, "utf8").trim();
    } catch {
      throw new Error(`GOLEM_KEY_FILE ${file} cannot be read`);
    }
  }
  if (!key) throw new Error("GOLEM_URL is set, so GOLEM_KEY (or GOLEM_KEY_FILE) must be set too");
  return { mode: "http", url, key };
}

/** The runs on a served golem over HTTP, or on the local daemon over its socket. */
export function openRuns(env: Env, user: string): { runs: GolemRuns; close: () => void; mode: Choice["mode"] } {
  const choice = chooseGolem(env);
  if (choice.mode === "http") return { runs: httpRuns({ url: choice.url, key: choice.key, user }), close: () => undefined, mode: "http" };
  return { ...connectRuns(), mode: "socket" };
}
