import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { buildActivationChecklist, type ActivationSignals } from "@/lib/activation/checklist";
import { getBeatGenQuota } from "@/lib/music-generation/beat-quota-core";

export const dynamic = "force-dynamic";

function hasRealAudio(path: unknown): boolean {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    !path.startsWith("mock://") &&
    !path.includes("pending")
  );
}

function metaOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isActiveTask(t: {
  active?: boolean | null;
  selected_in_plan?: boolean | null;
  status?: string | null;
}): boolean {
  if (t.active === false) return false;
  if (t.selected_in_plan === false) return false;
  if (String(t.status || "").toLowerCase() === "skipped") return false;
  return true;
}

/**
 * GET /api/activation/checklist
 * Real completion state for the first-song guide (Beat → Record → Booth → Export),
 * plus the artist's remaining free-beat allowance.
 */
export async function GET() {
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: projects } = await supabase
    .from("projects")
    .select("id, title, status, updated_at, metadata, edit_mode")
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false })
    .limit(25);

  const rows = (projects || []) as Array<{
    id: string;
    title?: string | null;
    status?: string | null;
    metadata?: unknown;
    edit_mode?: string | null;
  }>;
  const ids = rows.map((r) => r.id);
  const active = rows.find((r) => String(r.status || "").toLowerCase() !== "draft") || rows[0];

  const signals: ActivationSignals = {
    activeProjectId: active?.id || null,
    activeProjectTitle: active?.title || null,
    hasBeat: false,
    hasRecording: false,
    hasBoothArrangement: false,
    hasExport: false,
  };

  if (ids.length) {
    const [beatsRes, tasksRes, recsRes, songsRes, versionsRes, jobsRes] = await Promise.all([
      supabase.from("beats").select("project_id, audio_path, status").in("project_id", ids).limit(100),
      supabase
        .from("recording_tasks")
        .select("id, project_id, active, selected_in_plan, status, plan_source")
        .in("project_id", ids)
        .limit(500),
      supabase
        .from("recordings")
        .select("id, project_id, task_id, is_selected, audio_path, status, timeline_start_ms, timeline_end_ms")
        .in("project_id", ids)
        .limit(500),
      supabase.from("songs").select("project_id, audio_path, status").in("project_id", ids).limit(10),
      supabase
        .from("audio_versions")
        .select("project_id")
        .eq("kind", "master")
        .in("project_id", ids)
        .limit(10),
      supabase
        .from("jobs")
        .select("project_id, output_data")
        .eq("type", "PRODUCE_SONG")
        .in("status", ["complete", "completed"])
        .in("project_id", ids)
        .limit(50),
    ]);

    signals.hasBeat = (beatsRes.data || []).some(
      (b: { audio_path?: string | null; status?: string | null }) =>
        hasRealAudio(b.audio_path) || String(b.status || "").toLowerCase() === "ready"
    );

    const tasks = (tasksRes.data || []) as Array<{
      id: string;
      project_id: string | null;
      active?: boolean | null;
      selected_in_plan?: boolean | null;
      status?: string | null;
      plan_source?: string | null;
    }>;
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const activeTaskIds = new Set(tasks.filter(isActiveTask).map((t) => t.id));

    const recs = (recsRes.data || []) as Array<{
      id: string;
      project_id?: string | null;
      task_id?: string | null;
      is_selected?: boolean | null;
      audio_path?: string | null;
      status?: string | null;
      timeline_start_ms?: number | null;
      timeline_end_ms?: number | null;
    }>;
    const usableRecs = recs.filter(
      (r) =>
        hasRealAudio(r.audio_path) &&
        !["rejected", "failed"].includes(String(r.status || "").toLowerCase())
    );
    signals.hasRecording = usableRecs.length > 0;

    // Booth arrangement is done once a selected take is placed on the timeline,
    // multiple sections have selected takes on the active plan, or the song has
    // been handed off to Console for mixing.
    const arrangedTaskIds = new Set<string>();
    let placedOnTimeline = false;
    for (const r of usableRecs) {
      if (r.is_selected === false) continue;
      const tid = r.task_id ? String(r.task_id) : null;
      if (!tid || !activeTaskIds.has(tid)) continue;
      arrangedTaskIds.add(tid);
      if (r.timeline_start_ms != null || r.timeline_end_ms != null) placedOnTimeline = true;
      const task = taskById.get(tid);
      if (task && String(task.status || "").toLowerCase() === "completed") {
        arrangedTaskIds.add(tid);
      }
    }
    signals.hasBoothArrangement =
      placedOnTimeline ||
      arrangedTaskIds.size >= 2 ||
      rows.some((r) => String(r.edit_mode || "").toLowerCase() === "console");

    const producedMaster =
      (songsRes.data || []).some(
        (s: { audio_path?: string | null; status?: string | null }) =>
          hasRealAudio(s.audio_path) || String(s.status || "").toLowerCase() === "ready"
      ) ||
      (versionsRes.data || []).length > 0 ||
      (jobsRes.data || []).some((j: { output_data?: unknown }) => {
        const out = metaOf(j.output_data);
        return ["master_storage_path", "master_path", "masterPath"].some((k) =>
          hasRealAudio(out[k])
        );
      });
    const unlocked = rows.some((r) => {
      const meta = metaOf(r.metadata);
      return meta.download_unlocked === true || meta.session_paid === true;
    });
    signals.hasExport = producedMaster || unlocked;
  }

  let beatQuota: {
    isPaid: boolean;
    freeLimit: number;
    remaining: number;
    bonusBeats: number;
  } | null = null;
  try {
    const q = await getBeatGenQuota(user.id);
    beatQuota = {
      isPaid: q.isPaid,
      freeLimit: q.freeLimit,
      remaining: q.remaining,
      bonusBeats: Math.max(0, q.freeLimit - q.freeBaseAllowance),
    };
  } catch (e) {
    console.warn("[activation/checklist] beat quota unavailable", e);
  }

  return NextResponse.json(buildActivationChecklist(signals, beatQuota));
}
