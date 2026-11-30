import type { Database } from "bun:sqlite";
import { gazetteer, NEAR_KM, readText, type Home, type PlaceClass } from "./places.ts";

export const SCOPES = ["near", "country", "europe", "anywhere"] as const;
export type Scope = (typeof SCOPES)[number];

/** The classes each scope lets through: four fixed sets, one SQL filter per person. */
export const SCOPE_CLASSES: Record<Scope, PlaceClass[]> = {
  near: ["near", "rok"],
  country: ["near", "rok", "cz"],
  europe: ["near", "rok", "cz", "eu"],
  anywhere: ["near", "rok", "cz", "eu", "run", "rno", "world", "unk"],
};

export const isScope = (s: unknown): s is Scope => SCOPES.includes(s as Scope);

/** `class IN (...)` for a scope; the classes are our own constants, never user input. */
export const scopeSql = (scope: Scope, column = "scope_class"): string =>
  `${column} IN (${SCOPE_CLASSES[scope].map((c) => `'${c}'`).join(",")})`;

/**
 * THE DEFAULT HOME. Until the person has a profile (a row in `people`), newmonday measures from Prague, Czechia
 * and shows what is near it. This makes the Sources screen work before the profile screen exists.
 */
export const DEFAULT_HOME = { place: "Prague, Czechia", cc: "CZ", lat: 50.0755, lon: 14.4378, scope: "near" as Scope };

export type Person = Home & { place: string; scope: Scope; roles: string[]; isDefault: boolean };

/** A person from a home place, a scope, wanted roles and a radius, as the pipeline reads them. Unreadable things fall back to the defaults. */
export function personFrom(placeText: string, scopeRaw: unknown, roles: string[], radius: unknown): Person {
  const scope = isScope(scopeRaw) ? scopeRaw : DEFAULT_HOME.scope;
  const radiusKm = typeof radius === "number" && Number.isFinite(radius) && radius >= 1 ? radius : NEAR_KM;
  const first = readText(placeText, gazetteer()).places.find((p) => p.lat !== null && p.lon !== null);
  // A home we cannot read falls back to the default place, with the person's own scope and roles.
  if (!first || first.lat === null || first.lon === null) return { ...DEFAULT_HOME, scope, roles, isDefault: true, radiusKm };
  return { place: placeText, cc: first.cc, lat: first.lat, lon: first.lon, scope, roles, isDefault: false, radiusKm };
}

/** The person's home, scope and wanted roles: the first row of `people`, or the default home when there is none. */
export function resolveHome(db: Database): Person {
  const row = db.query("SELECT home_place AS place, scope, profile, radius_km AS radius FROM people ORDER BY id LIMIT 1").get() as
    | { place: string; scope: string; profile: string; radius: number }
    | null;
  if (!row) return { ...DEFAULT_HOME, roles: [], isDefault: true, radiusKm: NEAR_KM };
  let roles: string[] = [];
  try {
    const p = JSON.parse(row.profile) as { roles?: unknown };
    if (Array.isArray(p.roles)) roles = p.roles.filter((r): r is string => typeof r === "string" && r.trim() !== "");
  } catch {
    // an unreadable profile means no roles
  }
  return personFrom(row.place, row.scope, roles, row.radius);
}
