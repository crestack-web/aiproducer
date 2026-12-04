import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { resolveTaskAccess } from "@/lib/sessions/project-access";

type Ctx = { params: Promise<{ id: string; recordingId: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { id: taskId, recordingId } = await ctx.params;
  const { user, supabase: userClient, error } = await requireUser();
  if (error || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let exclusive = true;
  let resetConsoleClips = false;
  try {
    const body = await req.json().catch(() => ({}));
    if (body && body.exclusive === false) exclusive = false;
    // Booth take pick / new Booth take: the Console's split pieces belong to the old take
    if (body && body.reset_console_clips === true) resetConsoleClips = true;
  } catch {
    /* no body */
  }

  const access = await resolveTaskAccess(userClient, user.id, taskId, "record");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const supabase = access.db;
  const { data: task } = await supabase
    .from("recording_tasks")
    .select("id, project_id")
    .eq("id", taskId)
    .maybeSingle();
  if (!task) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { data: rec } = await supabase
    .from("recordings")
    .select("id")
    .eq("id", recordingId)
    .eq("task_id", taskId)
    .maybeSingle();
  if (!rec) return NextResponse.json({ error: "Recording not found" }, { status: 404 });

  if (exclusive) {
    await supabase.from("recordings").update({ is_selected: false }).eq("task_id", taskId);
  }
  const { data: updated, error: uErr } = await supabase
    .from("recordings")
    .update({ is_selected: true })
    .eq("id", recordingId)
    .select()
    .single();

  if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 });

  // Otherwise the Console keeps showing the old take's split pieces after a Booth take change.
  if (exclusive && resetConsoleClips) {
    try {
      const { data: t } = await supabase
        .from("recording_tasks")
        .select("metadata")
        .eq("id", taskId)
        .maybeSingle();
      const meta =
        t && t.metadata && typeof t.metadata === "object"
          ? { ...(t.metadata as Record<string, unknown>) }
          : null;
      if (meta && "console_clips" in meta) {
        delete meta.console_clips;
        delete meta.media_offset_ms;
        await supabase.from("recording_tasks").update({ metadata: meta }).eq("id", taskId);
      }
    } catch (e) {
      console.error("[select take] reset console clips", e);
    }
  }
  await unmarkTakesCleared(supabase, taskId);
  return NextResponse.json({ recording: updated });
}

async function unmarkTakesCleared(db: { from: (t: string) => any }, taskId: string) {
  try {
    const { data } = await db.from("recording_tasks").select("metadata").eq("id", taskId).maybeSingle();
    const meta = data?.metadata && typeof data.metadata === "object" ? { ...data.metadata } : null;
    if (meta && meta.takes_cleared) {
      delete meta.takes_cleared;
      await db.from("recording_tasks").update({ metadata: meta }).eq("id", taskId);
    }
  } catch {
    /* best effort */
  }
}
