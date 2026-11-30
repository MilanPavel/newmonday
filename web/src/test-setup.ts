import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(cleanup);

// jsdom has no WebGL: the map library is a fake in every test (see map-fake.ts).
vi.mock("maplibre-gl", () => import("./map-fake.ts"));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));
vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?url", () => ({ default: "/assets/worker.mjs" }));
vi.mock("pmtiles", () => ({ Protocol: class { tilev4 = () => undefined } }));
