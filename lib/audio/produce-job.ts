import { dropClearedTakes } from "@/lib/audio/active-plan-membership";
import { partitionTasksForProduce } from "@/lib/edit-ownership";
import { createServiceClient } from "@/lib/supabase/service";
import { MockMixProvider } from "@/lib/providers/mock-mix";
import { RoExMixProvider } from "@/lib/providers/roex";
import type { AudioMixProvider, StemKind } from "@/lib/audio/types";
import { resolveAudioUrl } from "@/lib/storage";
import { getRoexEnv } from "@/lib/env";
import { checkProjectProduceReady } from "@/lib/production/check-project-produce-ready";
import { resolveVocalRole } from "@/lib/ap-engine/roles";

export type RecordingRow = {
  id: string;
  task_id: string;
  is_selected: boolean | null;
  audio_path?: string | null;
  project_id?: string | null;
};
export type TakeRow = {
  id: string;
  task_id: string;
  audio_path: string | null;
  original_path?: string | null;
  processed_path?: string | null;
  duration_ms?: number | null;
  is_selected?: boolean | null;
  timeline_start_ms?: number | null;
  timeline_end_ms?: number | null;
  recording_offset_ms?: number | null;
  metadata?: Record<string, unknown> | null;
  status?: string | null;
  recording_tasks?: {
    id: string;
    type: string;
    start_ms: number | null;
    end_ms: number | null;
    title?: string | null;
    active?: boolean | null;
    selected_in_plan?: boolean | null;
    status?: string | null;
  } | null;
};
export type StemRow = { audio_path: string; kind: string };
export type JobOutput = {
  user_id?: string;
  mode?: string;
  mix_provider_task_id?: string;
  master_provider_task_id?: string;
  mix_storage_path?: string;
  master_storage_path?: string;
  mix_provider_url?: string;
  master_provider_url?: string;
  mix_version_id?: string;
  master_version_id?: string;
  mix_poll_attempts?: number;
  master_poll_attempts?: number;
  [key: string]: unknown;
};

/**
 * Production mode:
 * - ap (default): Internal AP Audio Production Engine — real DSP, no RoEx required
 * - roex: only when AUDIO_PIPELINE_MODE=roex AND ROEX_ALLOW_PRODUCE=true
 * - mock: explicit development only (AUDIO_PIPELINE_MODE=mock)
 *
 * RoEx is never the default. Leftover AUDIO_PIPELINE_MODE=roex without the
 * explicit allow flag still runs internal AP (avoids accidental RoEx 400s).
 */
export function getPipelineMode(): "ap" | "mock" | "roex" {
  const m = (process.env.AUDIO_PIPELINE_MODE || "").toLowerCase().trim();
  // Mock returns the raw beat/vocal as the "master" — never in production,
  // where that file is what a paying artist downloads.
  if (m === "mock" && process.env.NODE_ENV !== "production") return "mock";
  if (m === "roex" && process.env.ROEX_ALLOW_PRODUCE === "true") return "roex";
  // ap, internal, empty, roex-without-allow, or anything else → internal AP
  return "ap";
}

export function getMixProvider(): AudioMixProvider {
  const mode = getPipelineMode();
  if (mode === "roex") return new RoExMixProvider();
  // Mock only when explicitly requested — AP path does not use AudioMixProvider
  return new MockMixProvider();
}

/**
 * Stem kind for a recording task type. Derived from the AP engine's resolveVocalRole so
 * the two role mappers cannot drift (intro/outro vocals are lead-family stems).
 */
export function vocalStemKind(taskType: string): StemKind {
  const role = resolveVocalRole(taskType, null);
  switch (role) {
    case "double":
      return "DOUBLE";
    case "harmony_high":
    case "harmony_mid":
    case "harmony_low":
      return "HARMONY";
    case "adlib":
      return "ADLIBS";
    case "background":
      return "BACKGROUND";
    default:
      return "LEAD";
  }
}

export async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

function redactSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.includes("token=") || value.includes("X-API-Key") || value.includes("service_role")) {
      try {
        const u = new URL(value);
        return `${u.origin}${u.pathname}`;
      } catch {
        return "[redacted]";
      }
    }
    if (/eyJ[a-zA-Z0-9_-]{20,}/.test(value)) return "[redacted-jwt]";
    return value;
  }
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lk = k.toLowerCase();
      if (
        lk.includes("key") ||
        lk.includes("token") ||
        lk.includes("authorization") ||
        lk.includes("secret") ||
        lk.includes("password")
      ) {
        out[k] = "[redacted]";
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return value;
}

export function logProduce(fields: Record<string, unknown>) {
  console.info("[produce]", JSON.stringify(redactSecrets(fields)));
}

export async function toReadableUrl(path: string | null | undefined): Promise<string | null> {
  if (!path || path.startsWith("mock://")) return null;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return resolveAudioUrl(path, 7200);
}

export function asOutput(job: { output_data?: unknown; input_data?: unknown }): JobOutput {
  const out =
    job.output_data && typeof job.output_data === "object" ? (job.output_data as JobOutput) : {};
  const input =
    job.input_data && typeof job.input_data === "object" ? (job.input_data as JobOutput) : {};
  return { ...input, ...out };
}

export async function patchJob(
  supabase: ReturnType<typeof createServiceClient>,
  jobId: string,
  patch: Record<string, unknown>
) {
  await supabase.from("jobs").update(patch).eq("id", jobId);
}

/**
 * Enqueue PRODUCE_SONG. Caller must already have verified project ownership.
 * Re-produce is allowed after complete/failed.
 * In-flight jobs are deduped unless `force` is true (or the lock is stale).
 */
export async function enqueueProduceSong(
  projectId: string,
  userId: string,
  opts?: { force?: boolean; mutedTaskIds?: string[]; soloTaskIds?: string[] }
) {
  const supabase = createServiceClient();
  const force = Boolean(opts?.force);

  const { data: owned } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!owned) {
    throw new Error("Project not found or not owned by user");
  }

  const baseKey = `produce:${projectId}`;

  // jobs has created_at/started_at/completed_at — no updated_at (selecting it fails the whole query)
  const { data: inflight, error: inflightErr } = await supabase
    .from("jobs")
    .select("id, status, provider_task_id, stage, output_data, attempts, started_at, created_at")
    .eq("project_id", projectId)
    .eq("type", "PRODUCE_SONG")
    .in("status", ["queued", "processing"])
    .order("created_at", { ascending: false });
  if (inflightErr) {
    console.error("[enqueueProduceSong] inflight query failed", inflightErr.message);
  }

  const existing = (inflight && inflight[0]) || null;

  if (existing && !force) {
    const out =
      existing.output_data && typeof existing.output_data === "object"
        ? (existing.output_data as Record<string, unknown>)
        : {};
    const lockAt = typeof out.tick_lock_at === "string" ? Date.parse(out.tick_lock_at) : 0;
    const startedAt = existing.started_at ? Date.parse(String(existing.started_at)) : 0;
    const createdAt = existing.created_at ? Date.parse(String(existing.created_at)) : 0;
    const anchor = Math.max(lockAt || 0, startedAt || 0, createdAt || 0);
    const ageMs = anchor ? Date.now() - anchor : Number.POSITIVE_INFINITY;
    const staleMs = Number(process.env.PRODUCE_CLAIM_STALE_MS || 25 * 60_000);
    const isStale = !Number.isFinite(ageMs) || ageMs > Math.max(5 * 60_000, staleMs);

    if (!isStale) {
      logProduce({
        event: "enqueue_deduped",
        jobId: existing.id,
        projectId,
        status: existing.status,
        stage: existing.stage,
      });
      return {
        job_id: existing.id,
        status: existing.status,
        stage: existing.stage || existing.status,
        deduped: true,
      };
    }
  }

  // Readiness first: a Produce tap that can't start must never kill the run already in flight.
  const ready = await checkProjectProduceReady(projectId);
  if (!ready.canProduce) {
    throw new Error(ready.reason || "Record at least one selected part before producing.");
  }

  // force, or stale inflight: cancel ALL queued/processing produce jobs for this project
  if (inflight && inflight.length > 0) {
    for (const job of inflight) {
      const out =
        job.output_data && typeof job.output_data === "object"
          ? (job.output_data as Record<string, unknown>)
          : {};
      logProduce({
        event: "enqueue_supersede_inflight",
        jobId: job.id,
        projectId,
        status: job.status,
        stage: job.stage,
        force,
      });
      await supabase
        .from("jobs")
        .update({
          status: "failed",
          stage: "failed",
          progress: 100,
          error: force
            ? "Superseded — artist started a new Produce"
            : "Stale produce job superseded by a new run",
          completed_at: new Date().toISOString(),
          output_data: {
            ...out,
            superseded: true,
            superseded_at: new Date().toISOString(),
            supersede_reason: force ? "force" : "stale",
          },
        })
        .eq("id", job.id)
        .in("status", ["queued", "processing"]);
    }
  }

  const { count: priorCount } = await supabase
    .from("jobs")
    .select("*", { count: "exact", head: true })
    .eq("project_id", projectId)
    .eq("type", "PRODUCE_SONG");

  const attempt = (priorCount || 0) + 1;
  // Always unique per enqueue so re-produce never hits the unique index and returns an old job
  const idempotencyKey = `${baseKey}:attempt-${attempt}:${Date.now()}`;

  type PlanTaskRow = {
    id: string;
    active?: boolean | null;
    selected_in_plan?: boolean | null;
    status?: string;
    plan_source?: string | null;
    metadata?: unknown;
  };
  let activePlanTasks: PlanTaskRow[] | null = null;
  {
    // plan_source decides Booth vs Console ownership; older schemas may lack the column.
    const withOwner = await supabase
      .from("recording_tasks")
      .select("id, active, selected_in_plan, status, plan_source, metadata")
      .eq("project_id", projectId);
    if (!withOwner.error) {
      activePlanTasks = (withOwner.data as unknown as PlanTaskRow[] | null) ?? null;
    } else {
      const slim = await supabase
        .from("recording_tasks")
        .select("id, active, selected_in_plan, status")
        .eq("project_id", projectId);
      activePlanTasks = (slim.data as unknown as PlanTaskRow[] | null) ?? null;
    }
  }

  // Console-owned song: only Console-owned parts may be produced (what the Console shows).
  // Booth originals stay selected/active/completed after Open in Console; without this
  // they come back in the produced song after the artist deleted their Console copies.
  let projectEditMode: unknown = null;
  {
    const { data: modeRow, error: modeErr } = await supabase
      .from("projects")
      .select("*")
      .eq("id", projectId)
      .maybeSingle();
    if (!modeErr) {
      projectEditMode =
        (modeRow as unknown as { edit_mode?: string | null } | null)?.edit_mode ?? null;
    }
  }
  const ownership = partitionTasksForProduce(projectEditMode, activePlanTasks || []);
  const excludedOwnerTaskIds = ownership.excludedIds;

  const activeTaskIds = new Set(
    (activePlanTasks || [])
      .filter((t: { active?: boolean | null; selected_in_plan?: boolean | null; status?: string }) => {
        // selected_in_plan=false = artist removed from plan
        // active=false alone is NOT enough to drop (legacy console uploads)
        if (t.selected_in_plan === false) return false;
        if (t.status === "skipped") return false;
        if (t.active === false) {
          const st = (t.status || "").toLowerCase();
          // Keep completed/uploaded tracks so Produce matches session-preview
          if (!["completed", "complete", "done", "recorded", "produced"].includes(st)) {
            return false;
          }
        }
        return true;
      })
      .map((t: { id: string }) => t.id)
  );

  const hasPlanFields = (activePlanTasks || []).some(
    (t: { active?: boolean | null; selected_in_plan?: boolean | null }) =>
      t.active != null || t.selected_in_plan != null
  );
  if ((activePlanTasks || []).length > 0 && !hasPlanFields) {
    for (const t of activePlanTasks || []) {
      activeTaskIds.add((t as { id: string }).id);
    }
  }
  for (const id of excludedOwnerTaskIds) activeTaskIds.delete(id);
  // Console mute/solo at Produce time, same audibility rule as the mixer and
  // collectVocalsForProduce: solo set isolates, otherwise muted tracks are out.
  const mutedTaskIds = [...new Set(opts?.mutedTaskIds || [])];
  const soloTaskIds = [...new Set(opts?.soloTaskIds || [])];
  if (mutedTaskIds.length > 0 || soloTaskIds.length > 0) {
    const soloSet = new Set(soloTaskIds);
    const mutedSet = new Set(mutedTaskIds);
    for (const id of [...activeTaskIds]) {
      const audible = soloSet.size > 0 ? soloSet.has(id) : !mutedSet.has(id);
      if (!audible) activeTaskIds.delete(id);
    }
    logProduce({ event: "enqueue_mute_solo", projectId, mutedTaskIds, soloTaskIds });
  }
  if (excludedOwnerTaskIds.size > 0) {
    logProduce({
      event: "enqueue_excluded_booth_owned_in_console",
      projectId,
      excludedTaskIds: [...excludedOwnerTaskIds],
      diagnostics: ownership.diagnostics,
    });
  }

  let { data: selected, error: recErr } = await supabase
    .from("recordings")
    .select("id, task_id, is_selected, audio_path, project_id")
    .eq("project_id", projectId);

  if (recErr) console.error("enqueueProduceSong recordings", recErr);

  // Plan membership is by task_id only (not timestamps).
  let rows = ((selected || []) as RecordingRow[]).filter((r) => {
    if (r.task_id && excludedOwnerTaskIds.has(r.task_id)) return false;
    if (!hasPlanFields) return true;
    if (activeTaskIds.size === 0) return false;
    return Boolean(r.task_id) && activeTaskIds.has(r.task_id);
  });

  logProduce({
    event: "enqueue_plan_match",
    projectId,
    selectedTaskIds: [...activeTaskIds],
    allRecordingTaskIds: ((selected || []) as RecordingRow[]).map((r) => r.task_id),
    matchedCount: rows.length,
    hasPlanFields,
  });

  if (rows.length === 0) {
    const { data: completedTasks } = await supabase
      .from("recording_tasks")
      .select("id, active, selected_in_plan, status")
      .eq("project_id", projectId)
      .eq("status", "completed");

    const taskIds = (completedTasks || [])
      .filter((t: { id: string; active?: boolean | null; selected_in_plan?: boolean | null }) => {
        if (excludedOwnerTaskIds.has(t.id)) return false;
        if (t.selected_in_plan === false) return false;
        return true;
      })
      .map((t: { id: string }) => t.id);
    if (taskIds.length > 0) {
      const { data: viaTasks } = await supabase
        .from("recordings")
        .select("id, task_id, is_selected, audio_path, project_id")
        .in("task_id", taskIds);
      rows = (viaTasks || []) as RecordingRow[];
      for (const r of rows) {
        const any = r as RecordingRow & { project_id?: string };
        if (!any.project_id) {
          await supabase.from("recordings").update({ project_id: projectId }).eq("id", r.id);
        }
      }
    }
  }

  // Only recordings on the CURRENT active plan (removed AI tracks stay out).
  // Never re-activate deselected tasks — that would revive deleted blueprint vocals.
  if (rows.length === 0 && activeTaskIds.size > 0) {
    const onPlan = ((selected || []) as RecordingRow[]).filter(
      (r) =>
        Boolean(r.task_id) &&
        activeTaskIds.has(r.task_id) &&
        typeof r.audio_path === "string" &&
        r.audio_path.length > 0 &&
        !r.audio_path.startsWith("mock://")
    );
    if (onPlan.length > 0) {
      rows = onPlan;
      // Heal status only for tasks already on the active plan (do not flip selected_in_plan)
      for (const r of onPlan) {
        if (r.task_id) {
          await supabase
            .from("recording_tasks")
            .update({ status: "completed" })
            .eq("id", r.task_id)
            .eq("project_id", projectId);
        }
      }
      logProduce({
        event: "enqueue_active_plan_audio_heal",
        projectId,
        recording_count: onPlan.length,
        activeTaskIds: [...activeTaskIds],
      });
    }
  }

  if (rows.length === 0) {
    throw new Error(
      "No vocal on your current plan. Add or record a track that is still on the timeline, then Produce. Removed parts are not included."
    );
  }

  // Final safety: drop any row whose task is no longer active (stale cache / race)
  rows = rows.filter((r) => {
    if (!r.task_id) return false;
    if (excludedOwnerTaskIds.has(r.task_id)) return false;
    if (hasPlanFields && activeTaskIds.size > 0 && !activeTaskIds.has(r.task_id)) {
      return false;
    }
    return true;
  });
  if (rows.length === 0) {
    throw new Error(
      "No vocal on your current plan. Removed tracks are excluded from Produce."
    );
  }

  // Tracks whose recording was deleted in the Console: never auto-select an old take there
  {
    const taskIds = [...new Set(rows.map((r) => r.task_id).filter(Boolean))];
    if (taskIds.length) {
      const { data: metaRows } = await supabase
        .from("recording_tasks")
        .select("id, metadata")
        .in("id", taskIds);
      rows = dropClearedTakes(rows, (metaRows || []) as Array<{ id: string; metadata?: unknown }>);
      if (rows.length === 0) {
        throw new Error(
          "No vocal on your current plan. Add or record a track that is still on the timeline, then Produce. Removed parts are not included."
        );
      }
    }
  }

  const hasSelected = rows.some((r) => Boolean(r.is_selected));
  if (!hasSelected) {
    const byTask = new Map<string, string>();
    for (const r of rows) byTask.set(r.task_id, r.id);
    for (const recId of byTask.values()) {
      await supabase.from("recordings").update({ is_selected: true }).eq("id", recId);
    }
  } else {
    const byTask = new Map<string, RecordingRow[]>();
    for (const r of rows) {
      if (!byTask.has(r.task_id)) byTask.set(r.task_id, []);
      byTask.get(r.task_id)!.push(r);
    }
    for (const [, list] of byTask) {
      if (!list.some((r) => r.is_selected)) {
        await supabase.from("recordings").update({ is_selected: true }).eq("id", list[0].id);
      }
    }
  }

  const mode = getPipelineMode();
  const { data: job, error } = await supabase
    .from("jobs")
    .insert({
      project_id: projectId,
      type: "PRODUCE_SONG",
      status: "queued",
      progress: 0,
      stage: "queued",
      idempotency_key: idempotencyKey,
      input_data: {
        user_id: userId,
        mode,
        recording_count: rows.length,
        recording_ids: rows.map((r) => r.id),
        task_ids: [...new Set(rows.map((r) => r.task_id).filter(Boolean))],
        muted_task_ids: mutedTaskIds,
        solo_task_ids: soloTaskIds,
        roex_env: getRoexEnv(),
        attempt,
      },
      output_data: {
        user_id: userId,
        mode,
        attempt,
        fresh_enqueue: true,
        recording_ids: rows.map((r) => r.id),
        task_ids: [...new Set(rows.map((r) => r.task_id).filter(Boolean))],
        muted_task_ids: mutedTaskIds,
        solo_task_ids: soloTaskIds,
        // Never carry ap_checkpoint from a prior failed job
      },
      attempts: 0,
    })
    .select()
    .single();

  if (error || !job) {
    const { data: again } = await supabase
      .from("jobs")
      .select("id, status")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (again) return { job_id: again.id, status: again.status, deduped: true };
    throw error || new Error("Could not enqueue produce job");
  }

  await supabase.from("projects").update({ status: "processing" }).eq("id", projectId);
  logProduce({
    event: "enqueued",
    jobId: job.id,
    projectId,
    mode,
    status: "queued",
    active_artist_plan: true,
    attempt,
  });
  return { job_id: job.id, status: job.status, stage: "queued", deduped: false, recording_count: rows.length };
}
