import { roleCan, type ApSessionRole } from "./types";

/** What a route needs: any member, a recording role, an editing role, or the project owner. */
export type ProjectNeed = "view" | "record" | "edit" | "owner";

const ROLE_RANK: Record<ApSessionRole, number> = { owner: 4, producer: 3, artist: 2, listener: 1 };

export function roleMeets(role: ApSessionRole, need: ProjectNeed): boolean {
  if (role === "owner") return true;
  if (need === "owner") return false;
  if (need === "view") return true;
  if (need === "record") return roleCan(role, "record");
  return roleCan(role, "editProject");
}

/** Pick the strongest role from a set of memberships (a user can be in more than one active session). */
export function strongestRole(roles: ApSessionRole[]): ApSessionRole | null {
  let best: ApSessionRole | null = null;
  for (const r of roles) if (!best || ROLE_RANK[r] > ROLE_RANK[best]) best = r;
  return best;
}

