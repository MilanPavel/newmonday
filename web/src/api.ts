export type Stats = {
  read: number;
  inArea: number;
  matches: number;
  needsYou: number;
  applications: number;
  feeds: number;
  snapshot: string | null;
};

export const NO_STATS: Stats = { read: 0, inArea: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null };

export async function fetchStats(): Promise<Stats> {
  const res = await fetch("/api/stats");
  if (!res.ok) throw new Error(`stats: ${res.status}`);
  return (await res.json()) as Stats;
}
