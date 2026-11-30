import type { Lib } from "./map-view.ts";

let protocolAdded = false;

/** The map library and its stylesheet, loaded when the map is first shown, so the list paints first and a failed load only costs the map. */
export async function loadLib(): Promise<Lib> {
  const [lib, worker] = await Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"), import("maplibre-gl/dist/maplibre-gl.css")]);
  // The bundler serves the worker as a file of its own; the library cannot find it by itself.
  (lib as unknown as Lib).setWorkerUrl?.(worker.default);
  return lib as unknown as Lib;
}

/** Let MapLibre read `pmtiles://` addresses: the offline file is read with range requests, tile by tile. */
export async function addPmtiles(lib: Lib): Promise<void> {
  if (protocolAdded) return;
  const { Protocol } = await import("pmtiles");
  const protocol = new Protocol();
  lib.addProtocol("pmtiles", protocol.tilev4 as unknown as Parameters<Lib["addProtocol"]>[1]);
  protocolAdded = true;
}
