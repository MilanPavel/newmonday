import type { GolemHub } from "./hub.ts";

/** Is golem set up now? A screen shows the reason when not; it never keeps the person from pressing a button. */
export async function golemState(hub: GolemHub): Promise<{ golem: { available: boolean; reason: string | null } }> {
  try {
    await hub.get();
    return { golem: { available: true, reason: null } };
  } catch (e) {
    return { golem: { available: false, reason: e instanceof Error ? e.message : String(e) } };
  }
}
