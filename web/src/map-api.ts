/** What the server says about the map: which tiles it uses, and the home point and radius for the ring. */
export type MapInfo = {
  tiles: "online" | "offline";
  /** The address of the offline tiles file on this server, when there is one. */
  file: string | null;
  bytes: number | null;
  /** The home, drawn on the map and nowhere else. null until the person sets one. */
  home: { lat: number; lon: number; radiusKm: number; countryBounds: [number, number, number, number] | null; /** [west, south, east, north] around the jobs inside the radius: the map starts fitted to it. Absent or null when there are none. */ jobsBox?: [number, number, number, number] | null } | null;
};

const isInfo = (v: unknown): v is MapInfo => {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (o["tiles"] === "online" || o["tiles"] === "offline") && "home" in o;
};

export async function fetchMapInfo(signal?: AbortSignal): Promise<MapInfo> {
  const res = await fetch("/api/map", { signal });
  if (!res.ok) throw new Error(`/api/map: ${res.status}`);
  const v: unknown = await res.json();
  if (!isInfo(v)) throw new Error("/api/map: not the answer expected");
  return v;
}

/**
 * What the Privacy text says about the map, for the Profile page's "Map tiles" line. A tile request tells the tile server which
 * area is in view and nothing more: the home point and the radius are drawn on this machine and go nowhere.
 */
export const mapTilesText = (tiles: MapInfo["tiles"]): string =>
  tiles === "offline"
    ? "Offline, from the file map.pmtiles in your data folder. No tile request leaves this machine."
    : "Online, from OpenFreeMap. A tile request tells it which area you are looking at, never your home, your radius or your postings.";
