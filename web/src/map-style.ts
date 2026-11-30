/** The map's looks: paper. The same colours for the online style (OpenFreeMap's positron, recoloured) and for the offline one. */
export const PAPER = {
  land: "#efefea",
  water: "#d5dbdc",
  green: "#e6e8df",
  building: "#e2e2dc",
  buildingLine: "#d6d6cf",
  road: "#f9f9f6",
  roadCasing: "#d9d9d3",
  minor: "#f6f6f3",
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

/**
 * The offline style, for a `.pmtiles` file in the OpenMapTiles layout (what OpenFreeMap and Protomaps' basemap extracts carry).
 * No `glyphs` and no symbol layers: this first version draws the offline map without text labels, because fonts would be new assets.
 */
export function offlineStyle(tilesUrl: string): Style {
  const road = (id: string, filter: unknown[], color: string, width: unknown, extra: Record<string, unknown> = {}): Layer => ({
    id,
    type: "line",
    source: "tiles",
    "source-layer": "transportation",
    filter,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": width, ...extra },
  });
  const cls = (...c: string[]) => ["in", ["get", "class"], ["literal", c]];
  return {
    version: 8,
    sources: { tiles: { type: "vector", url: `pmtiles://${tilesUrl}`, attribution: "© OpenStreetMap contributors" } },
    layers: [
      { id: "background", type: "background", paint: { "background-color": PAPER.land } },
      { id: "landcover_wood", type: "fill", source: "tiles", "source-layer": "landcover", filter: ["in", ["get", "class"], ["literal", ["wood", "grass"]]], paint: { "fill-color": PAPER.green } },
      { id: "park", type: "fill", source: "tiles", "source-layer": "park", paint: { "fill-color": PAPER.green } },
      { id: "landuse_green", type: "fill", source: "tiles", "source-layer": "landuse", filter: cls("cemetery", "pitch", "playground"), paint: { "fill-color": PAPER.green } },
      { id: "water", type: "fill", source: "tiles", "source-layer": "water", paint: { "fill-color": PAPER.water } },
      { id: "waterway", type: "line", source: "tiles", "source-layer": "waterway", paint: { "line-color": PAPER.water, "line-width": W(8, 0.6, 18, 4) } },
      { id: "building", type: "fill", source: "tiles", "source-layer": "building", minzoom: 13, paint: { "fill-color": PAPER.building, "fill-outline-color": PAPER.buildingLine } },
      road("road_minor_casing", cls("minor", "service", "track"), PAPER.roadCasing, W(13, 0.8, 20, 14), { "line-gap-width": 0 }),
      road("road_minor", cls("minor", "service", "track"), PAPER.minor, W(13, 0.5, 20, 12)),
      road("road_major_casing", cls("primary", "secondary", "tertiary", "trunk"), PAPER.roadCasing, W(7, 1, 20, 20)),
      road("road_major", cls("primary", "secondary", "tertiary", "trunk"), PAPER.road, W(7, 0.5, 20, 18)),
      road("road_motorway_casing", cls("motorway"), PAPER.roadCasing, W(5, 1, 20, 24)),
      road("road_motorway", cls("motorway"), PAPER.road, W(5, 0.6, 20, 21)),
      road("rail", cls("rail", "transit"), PAPER.rail, W(10, 0.6, 20, 3, 1.3)),
      { id: "boundary_country", type: "line", source: "tiles", "source-layer": "boundary", filter: ["==", ["get", "admin_level"], 2], paint: { "line-color": PAPER.border, "line-width": W(0, 0.5, 8, 1.2, 1.2), "line-dasharray": [3, 2] } },
    ],
  };
}
