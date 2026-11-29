import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/server";
import type { ApSessionRole } from "./types";
import { roleMeets, strongestRole, type ProjectNeed } from "./role-access";
export { roleMeets, strongestRole, type ProjectNeed } from "./role-access";

/**
 * Project access for owners and collaborators in an active AP session.
 *
 * Owners keep using their own (RLS) client. Session members are checked here
 * against their role, then get a service client scoped by the caller to this
 * project's rows only. Non-members always get 404 so project ids don't leak.
 *
 * Needs:
 *  - "view":   any active member (owner, producer, artist, listener)
 *  - "record": roles that can record (owner, producer, artist)
 *  - "edit":   roles that can edit the project (owner, producer)
 *  - "owner":  project owner only (Produce, Master, download, checkout, delete)
 */

export type ProjectAccess =
  | {
      ok: true;
      role: ApSessionRole;
      isOwner: boolean;
      ownerId: string;
      sessionId: string | null;
      /** Client to use for this project's rows. */
      db: SupabaseClient;
    }
  | { ok: false; status: 403 | 404; error: string };

export async function resolveProjectAccess(
  userClient: SupabaseClient,
  userId: string,
  projectId: string,
  need: ProjectNeed
): Promise<ProjectAccess> {
  const notFound = { ok: false as const, status: 404 as const, error: "Not found" };
  if (!projectId) return notFound;

  // Fast path: the owner's own client sees the row through RLS.
  const { data: own } = await userClient
    .from("projects")
    .select("id, user_id")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (own) {
    return { ok: true, role: "owner", isOwner: true, ownerId: userId, sessionId: null, db: userClient };
  }
  if (need === "owner") return notFound;

  let svc: SupabaseClient;
  try {
    svc = createServiceClient();
  } catch {
    return notFound;
  }

  const { data: project } = await svc.from("projects").select("id, user_id").eq("id", projectId).maybeSingle();
  if (!project) return notFound;

  const { data: sessions } = await svc
    .from("ap_sessions")
    .select("id")
    .eq("project_id", projectId)
    .eq("status", "active");
  const sessionIds = (sessions || []).map((s: { id: string }) => s.id);
  if (sessionIds.length === 0) return notFound;

  const { data: memberships } = await svc
    .from("ap_session_members")
    .select("session_id, role, left_at")
    .in("session_id", sessionIds)
    .eq("user_id", userId);
  const active = (memberships || []).filter((m: { left_at: string | null }) => !m.left_at) as {
    session_id: string;
    role: ApSessionRole;
  }[];
  const role = strongestRole(active.map((m) => m.role));
  if (!role) return notFound;

  if (!roleMeets(role, need)) {
    return { ok: false, status: 403, error: `Your role (${role}) can't do this in the session` };
  }
  const sessionId = active.find((m) => m.role === role)?.session_id || null;
  return { ok: true, role, isOwner: false, ownerId: String(project.user_id), sessionId, db: svc };
}

/**
 * Resolve access through a recording task (routes keyed by task id).
 * Looks up the task's project first, then applies resolveProjectAccess.
 */
export async function resolveTaskAccess(
  userClient: SupabaseClient,
  userId: string,
  taskId: string,
  need: ProjectNeed
): Promise<(ProjectAccess & { projectId?: string })> {
  const { data: ownTask } = await userClient
    .from("recording_tasks")
    .select("id, project_id")
    .eq("id", taskId)
    .maybeSingle();
  let projectId = (ownTask?.project_id as string) || "";
  if (!projectId && need !== "owner") {
    try {
      const svc = createServiceClient();
      const { data: t } = await svc.from("recording_tasks").select("project_id").eq("id", taskId).maybeSingle();
      projectId = (t?.project_id as string) || "";
    } catch {
      /* fall through to not found */
    }
  }
  if (!projectId) return { ok: false, status: 404, error: "Not found" };
  const access = await resolveProjectAccess(userClient, userId, projectId, need);
  return access.ok ? { ...access, projectId } : access;
}
