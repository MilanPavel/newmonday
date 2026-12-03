/** What the Admin part reads beyond the Sources screens: the people and their role. */
import { ApiError, call } from "./api.ts";
import type { Role } from "./role.ts";

export type Person = { id: number; name: string; role: Role; you: boolean };

const isPerson = (v: unknown): v is Person => typeof v === "object" && v !== null && typeof (v as Person).id === "number" && ((v as Person).role === "admin" || (v as Person).role === "member");

function people(v: unknown): Person[] {
  const list = typeof v === "object" && v !== null ? (v as { people?: unknown }).people : null;
  if (!Array.isArray(list) || !list.every(isPerson)) throw new ApiError("/api/people: not the answer expected");
  return list;
}

export const getPeople = async (): Promise<Person[]> => people(await call<unknown>("GET", "/api/people"));
/** Change a role. Fails with the server's words when this is the last admin. */
export const setRole = async (id: number, role: Role): Promise<Person[]> => people(await call<unknown>("PUT", `/api/people/${id}`, { role }));
