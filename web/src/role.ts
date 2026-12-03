import { createContext, useContext } from "react";

export type Role = "admin" | "member";

/**
 * What the person using this server is, for the parts of a page that only an admin sees (a link to Admin, a note about job sites).
 * The App gives the real role (null until the server has said, which is "not admin"). Outside the App it is admin, so a part rendered alone shows everything.
 * The server refuses the admin routes to a member whatever the page shows.
 */
export const RoleContext = createContext<Role | null>("admin");

export const useIsAdmin = (): boolean => useContext(RoleContext) === "admin";
