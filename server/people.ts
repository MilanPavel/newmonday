import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";

export type Role = "admin" | "member";

export type PersonRow = { id: number; name: string; role: Role; you: boolean };

const isRole = (v: unknown): v is Role => v === "admin" || v === "member";

/**
 * The role of the person using this server. Today the app has one person, the first row; `NEWMONDAY_PERSON` (handed in as `override`) names another
 * row by id, which is how a member can be tried. An id that is no row is nobody: a member. With no row at all nobody has set the app up yet: admin.
 */
export function roleOf(db: Database, override?: number): Role {
  if (override !== undefined) {
    const r = db.query("SELECT role FROM people WHERE id = ?").get(override) as { role: Role } | null;
    return r?.role === "admin" ? "admin" : "member";
  }
  const first = db.query("SELECT role FROM people ORDER BY id LIMIT 1").get() as { role: Role } | null;
  return first ? first.role : "admin";
}

/** The people and their role, the person using the server marked. */
export function listPeople(db: Database, override?: number): PersonRow[] {
  const rows = db.query("SELECT id, name, role FROM people ORDER BY id").all() as { id: number; name: string; role: Role }[];
  const me = override ?? rows[0]?.id;
  return rows.map((r) => ({ ...r, you: r.id === me }));
}

/** Change a role. The last admin stays admin: that is said, not silently ignored (409). */
export function setRole(db: Database, id: number, role: unknown): void {
  if (!isRole(role)) throw new Refused("the role is admin or member");
  const row = db.query("SELECT role FROM people WHERE id = ?").get(id) as { role: Role } | null;
  if (!row) throw new Refused("no such person", 404);
  if (row.role === "admin" && role === "member") {
    const admins = (db.query("SELECT COUNT(*) AS n FROM people WHERE role = 'admin'").get() as { n: number }).n;
    if (admins <= 1) throw new Refused("this is the last admin. Make someone else admin first, then change this one.", 409);
  }
  db.query("UPDATE people SET role = ? WHERE id = ?").run(role, id);
}

/** The paths only an admin may use: the Sources screens and what they change (the Admin part). Run, state and events stay open: Today and the profile read them. */
export function isAdminPath(path: string, method: string): boolean {
  if (/^\/api\/(sources|employers|people|companies|directory)(\/|$)/.test(path)) return true;
  if (/^\/api\/places\/(stats|companies|background|queue|model|hand)$/.test(path)) return true;
  if (/^\/api\/run\/(stop|history|stage\/[a-z]+|job\/\d+|\d+)$/.test(path)) return true;
  return path === "/api/run" && method !== "GET" && method !== "HEAD";
}
