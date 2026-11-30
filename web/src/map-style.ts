/** The map's looks: paper. The same colours for the online style (OpenFreeMap's positron, recoloured) and for the offline one. */
export const PAPER = {
  land: "#efefea",
  water: "#d5dbdc",
  green: "#e6e8df",
  building: "#e2e2dc",
  buildingLine: "#d6d6cf",
  road: "#fdfdfb",
  roadCasing: "#cbcbc4",
  minor: "#fbfbf9",
  rail: "#d0d0ca",
  border: "#a4a49d",
  text: "#5d605a",
  halo: "#f6f6f3",
} as const;

type Layer = { id: string; type: string; paint?: Record<string, unknown>; layout?: Record<string, unknown>; [k: string]: unknown };
export type Style = { version: number; layers: Layer[]; [k: string]: unknown };

/** OpenFreeMap's positron style with its greys swapped for paper. Works on a copy. */
export function paperize(style: Style): Style {
  const out: Style = structuredClone(style);
  for (const l of out.layers) {
    const paint = (l.paint ??= {});
    const id = l.id;
    if (l.type === "background") paint["background-color"] = PAPER.land;
    else if (l.type === "fill" && /^water/.test(id)) paint["fill-color"] = PAPER.water;
    else if (l.type === "fill" && /park|wood|grass|landuse/.test(id)) paint["fill-color"] = PAPER.green;
    else if (l.type === "fill" && /building/.test(id)) {
      paint["fill-color"] = PAPER.building;
      paint["fill-outline-color"] = PAPER.buildingLine;
    } else if (l.type === "line" && /casing/.test(id)) paint["line-color"] = PAPER.roadCasing;
    else if (l.type === "line" && /highway_(major|motorway)_inner|motorway_bridge_inner/.test(id)) paint["line-color"] = PAPER.road;
    else if (l.type === "line" && /highway_minor|highway_path/.test(id)) paint["line-color"] = PAPER.minor;
    else if (l.type === "line" && /^waterway/.test(id)) paint["line-color"] = PAPER.water;
    else if (l.type === "line" && /^boundary/.test(id)) paint["line-color"] = PAPER.border;
    if (l.type === "symbol" && l.layout && l.layout["text-field"] !== undefined) {
      paint["text-color"] = PAPER.text;
      paint["text-halo-color"] = PAPER.halo;
      paint["text-halo-width"] = 1.4;
    }
  }
  return out;
}

const W = (a: number, b: number, c: number, d: number, k = 1.4) => ["interpolate", ["exponential", k], ["zoom"], a, b, c, d];

type Filter = unknown[];
/** The kind of a feature in either layout: OpenMapTiles says `class`, Protomaps `kind` (`pmap:kind` before 2024). */
const kind = ["coalesce", ["get", "kind"], ["get", "pmap:kind"], ["get", "class"]];
const kindIn = (...k: string[]): Filter => ["in", kind, ["literal", k]];

const GREEN = ["wood", "grass", "forest", "grassland", "scrub", "park", "national_park", "nature_reserve", "cemetery", "golf_course", "pitch", "playground", "garden", "zoo", "meadow", "village_green", "recreation_ground", "heath"];

/**
 * The offline style, for a `.pmtiles` file. It draws two layouts at once, since a layer that a file does not have draws nothing:
 * Protomaps' basemap (earth, landcover, landuse, water, roads, buildings, boundaries), which is what `pmtiles extract` cuts from
 * build.protomaps.com, and OpenMapTiles' (landcover, park, water, transportation, building, boundary), which Planetiler builds.
 * No `glyphs` and no symbol layers: this first version draws the offline map without text labels, because fonts would be new assets.
 */
export function offlineStyle(tilesUrl: string): Style {
  const line = (id: string, layer: string, filter: Filter | undefined, color: string, width: unknown, extra: Record<string, unknown> = {}): Layer => ({
    id,
    type: "line",
    source: "tiles",
    "source-layer": layer,
    ...(filter ? { filter } : {}),
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": width, ...extra },
  });
  const fill = (id: string, layer: string, filter: Filter | undefined, color: string, extra: Record<string, unknown> = {}, minzoom?: number): Layer => ({
    id,
    type: "fill",
    source: "tiles",
    "source-layer": layer,
    ...(filter ? { filter } : {}),
    ...(minzoom ? { minzoom } : {}),
    paint: { "fill-color": color, ...extra },
  });
  const MINOR = kindIn("minor_road", "service", "track", "minor", "other");
  const MAJOR = kindIn("major_road", "medium_road", "primary", "secondary", "tertiary", "trunk");
  const MOTORWAY = kindIn("highway", "motorway");
  const surface: Filter = ["!=", ["get", "is_tunnel"], true];
  const roads = (layer: string): Layer[] => [
    line(`${layer}_minor_casing`, layer, ["all", MINOR, surface], PAPER.roadCasing, W(12, 1, 20, 17)),
    line(`${layer}_minor`, layer, ["all", MINOR, surface], PAPER.minor, W(12, 0.5, 20, 13)),
    line(`${layer}_major_casing`, layer, ["all", MAJOR, surface], PAPER.roadCasing, W(7, 1.3, 20, 24)),
    line(`${layer}_major`, layer, ["all", MAJOR, surface], PAPER.road, W(7, 0.7, 20, 21)),
    line(`${layer}_motorway_casing`, layer, ["all", MOTORWAY, surface], PAPER.roadCasing, W(5, 1.6, 20, 28)),
    line(`${layer}_motorway`, layer, ["all", MOTORWAY, surface], PAPER.road, W(5, 0.9, 20, 25)),
    line(`${layer}_rail`, layer, kindIn("rail", "transit"), PAPER.rail, W(10, 0.6, 20, 3, 1.3)),
  ];
  return {
    version: 8,
    sources: { tiles: { type: "vector", url: `pmtiles://${tilesUrl}`, attribution: "© OpenStreetMap contributors" } },
    layers: [
      { id: "background", type: "background", paint: { "background-color": PAPER.land } },
      fill("landcover", "landcover", kindIn(...GREEN), PAPER.green),
      fill("landuse", "landuse", kindIn(...GREEN), PAPER.green),
      fill("park", "park", undefined, PAPER.green),
      fill("water", "water", ["==", ["geometry-type"], "Polygon"], PAPER.water),
      line("waterway", "waterway", undefined, PAPER.water, W(8, 0.6, 18, 4)),
      line("water_line", "water", ["==", ["geometry-type"], "LineString"], PAPER.water, W(8, 0.6, 18, 4)),
      fill("buildings", "buildings", undefined, PAPER.building, { "fill-outline-color": PAPER.buildingLine }, 13),
      fill("building", "building", undefined, PAPER.building, { "fill-outline-color": PAPER.buildingLine }, 13),
      ...roads("roads"),
      ...roads("transportation"),
      line("boundaries", "boundaries", ["any", ["==", kind, "country"], ["==", ["get", "admin_level"], 2]], PAPER.border, W(0, 0.5, 8, 1.2, 1.2), { "line-dasharray": [3, 2] }),
      line("boundary", "boundary", ["==", ["get", "admin_level"], 2], PAPER.border, W(0, 0.5, 8, 1.2, 1.2), { "line-dasharray": [3, 2] }),
    ],
  };
}
