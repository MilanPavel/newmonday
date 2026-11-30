/**
 * `just try <workflow> <input.json>`: runs one newmonday workflow on the local daemon, or on a served golem when GOLEM_URL is set, and
 * prints its output. A review the run raises is shown and asked on the terminal.
 */
import { readFileSync } from "node:fs";
import { openRuns, personUser } from "./select.ts";
import type { GolemRuns, Verdict, WorkflowName } from "./types.ts";

const NAMES: readonly WorkflowName[] = ["intake", "score_one", "nightly_scout", "prepare_application", "rehearse_turn", "mcp_scout", "find_offices", "prep_pack", "draft_stories", "thank_you", "drill_feedback"];

function ask(question: string): string {
  return (prompt(question) ?? "").trim();
}

async function answerReviews(runs: GolemRuns, id: string): Promise<void> {
  for (const review of (await runs.status(id)).reviews) {
    console.error(`\n${review.ask}\n${JSON.stringify(review.draft, null, 2)}`);
    let verdict = ask("approve, edit or reject? ");
    while (verdict !== "approve" && verdict !== "edit" && verdict !== "reject") verdict = ask("approve, edit or reject? ");
    const text = verdict === "edit" ? ask("what should change? ") : undefined;
    await runs.answer(id, review.interrupt, verdict as Verdict, text);
  }
}

async function main(argv: string[]): Promise<number> {
  const [name, file] = argv;
  if (!NAMES.includes(name as WorkflowName) || file === undefined) {
    console.error(`usage: just try <${NAMES.join("|")}> <input.json>`);
    return 2;
  }
  const input = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const user = personUser(Number(process.env["NEWMONDAY_PERSON"] ?? "1"));
  const { runs, close, mode } = openRuns(process.env, user);
  console.error(`golem over ${mode}`);
  try {
    const id = await runs.start(name as WorkflowName, input, { user });
    console.error(`run ${id}`);
    for await (const event of runs.events(id)) {
      if (event.kind === "step") console.error(`  ${event.status.padEnd(8)} ${event.title}`);
      else if (event.state === "input-required") await answerReviews(runs, id);
      else if (event.state === "failed") {
        console.error(`failed: ${event.error ?? "no reason given"}`);
        return 1;
      } else if (event.state === "canceled") {
        console.error("canceled");
        return 1;
      }
    }
    console.log(JSON.stringify(await runs.output(id), null, 2));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    close();
  }
}

process.exit(await main(process.argv.slice(2)));
