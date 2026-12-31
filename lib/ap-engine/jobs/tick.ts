/**
 * Integrate AP arrangement engine with existing produce jobs.
 * Assembles ALL recorded sections onto the beat timeline (full song).
 */

import { createServiceClient } from "@/lib/supabase/service";
import {
  productionMasterPath,
  productionMixPath,
  uploadBuffer,
} from "@/lib/storage";
import type { ApStage } from "../types";
import { collectVocalsForProduce } from "./collect-vocals";
import { runFullProduceWithCheckpoints } from "./run-full-phased";
import { nextSongVersion, versionLabel, versionTitle } from "@/lib/produce-quota";

export async function runInternalApProduceJob(opts: {
  jobId: string;
  projectId: string;
  userId: string;
}): Promise<{ complete: boolean; error?: string }> {
  const { jobId, projectId, userId } = opts;
  const supabase = createServiceClient();

  const patch = async (stage: string, progress: number, extra?: Record<string, unknown>) => {
    const { data: job } = await supabase.from("jobs").select("output_data").eq("id", jobId).single();
    const out = { ...((job?.output_data as object) || {}), ...(extra || {}), mode: "ap", provider: "ap-internal" };
    await supabase
      .from("jobs")
      .update({
        status:
          stage === "failed"
            ? "failed"
            : stage === "completed" || stage === "complete"
              ? "complete"
              : "processing",
        stage,
        progress,
        output_data: out,
        ...(stage === "completed" || stage === "complete" || stage === "failed"
          ? { completed_at: new Date().toISOString() }
          : {}),
        ...(stage === "failed" && extra?.error ? { error: String(extra.error) } : {}),
      })
      .eq("id", jobId)
      // Never resurrect a job the artist cancelled or a newer Produce superseded.
      .in("status", ["queued", "processing"]);
  };

  /** True while this job is still the live run (not cancelled / superseded / failed elsewhere). */
  const stillActive = async (): Promise<boolean> => {
    const { data: j } = await supabase
      .from("jobs")
      .select("status, output_data")
      .eq("id", jobId)
      .maybeSingle();
    if (!j) return false;
    const st = String(j.status || "").toLowerCase();
    if (st !== "processing" && st !== "queued") return false;
    const o =
      j.output_data && typeof j.output_data === "object"
        ? (j.output_data as Record<string, unknown>)
        : {};
    return o.cancelled !== true && o.superseded !== true;
  };

  /** Move the project out of "processing" only if no newer Produce owns it. */
  const restoreProjectIfOwner = async () => {
    const { data: newer } = await supabase
      .from("jobs")
      .select("id")
      .eq("project_id", projectId)
      .eq("type", "PRODUCE_SONG")
      .in("status", ["queued", "processing"])
      .neq("id", jobId)
      .limit(1);
    if (newer && newer.length) return;
    const { count: masters } = await supabase
      .from("audio_versions")
      .select("id", { count: "exact", head: true })
      .eq("project_id", projectId)
      .eq("kind", "master");
    await supabase
      .from("projects")
      .update({ status: (masters || 0) > 0 ? "complete" : "recording" })
      .eq("id", projectId);
  };

  const report = async (stage: ApStage) => {
    const progressMap: Record<string, number> = {
      queued: 5,
      analyzing: 18,
      restoring: 32,
      polishing: 42,
      producing: 52,
      arranging: 62,
      mixing: 78,
      mastering: 88,
      quality_check: 94,
      completed: 100,
      failed: 100,
    };
    await patch(stage === "completed" ? "complete" : stage, progressMap[stage] ?? 40);
  };

  try {
    const { data: project } = await supabase
      .from("projects")
      .select("id, title, genre, mood, tempo, metadata")
      .eq("id", projectId)
      .single();

    const { resolveProjectBeat } = await import("@/lib/audio/resolve-project-beat");
    const { beat: resolvedBeat, diagnostics: beatDiag } = await resolveProjectBeat(
      supabase,
      projectId
    );
    console.info(
      "[ap-tick] beat resolve",
      JSON.stringify({ jobId, projectId, beatDiag, path: resolvedBeat?.audio_path?.slice(0, 80) })
    );

    if (!resolvedBeat?.audio_path) {
      await patch("failed", 100, {
        error: "Beat validation failed — add a beat before Produce.",
        beatDiag,
      });
      await restoreProjectIfOwner();
      return { complete: false, error: "Beat validation failed" };
    }
    const beat = resolvedBeat;

    const { data: jobRow } = await supabase
      .from("jobs")
      .select("input_data, output_data")
      .eq("id", jobId)
      .maybeSingle();
    const jobIn =
      jobRow?.input_data && typeof jobRow.input_data === "object"
        ? (jobRow.input_data as Record<string, unknown>)
        : {};
    const jobOut =
      jobRow?.output_data && typeof jobRow.output_data === "object"
        ? (jobRow.output_data as Record<string, unknown>)
        : {};
    const allowedRecordingIds = (
      (Array.isArray(jobIn.recording_ids) && jobIn.recording_ids) ||
      (Array.isArray(jobOut.recording_ids) && jobOut.recording_ids) ||
      []
    ).map(String);
    const allowedTaskIds = (
      (Array.isArray(jobIn.task_ids) && jobIn.task_ids) ||
      (Array.isArray(jobOut.task_ids) && jobOut.task_ids) ||
      []
    ).map(String);
    const mutedTaskIds = (
      (Array.isArray(jobIn.muted_task_ids) && jobIn.muted_task_ids) ||
      (Array.isArray(jobOut.muted_task_ids) && jobOut.muted_task_ids) ||
      []
    ).map(String);
    const soloTaskIds = (
      (Array.isArray(jobIn.solo_task_ids) && jobIn.solo_task_ids) ||
      (Array.isArray(jobOut.solo_task_ids) && jobOut.solo_task_ids) ||
      []
    ).map(String);
    const { vocals, placementLog, diagnostics: vocalDiag } = await collectVocalsForProduce(
      supabase,
      projectId,
      {
        allowedRecordingIds: allowedRecordingIds.length ? allowedRecordingIds : undefined,
        allowedTaskIds: allowedTaskIds.length ? allowedTaskIds : undefined,
        mutedTaskIds: mutedTaskIds.length ? mutedTaskIds : undefined,
        soloTaskIds: soloTaskIds.length ? soloTaskIds : undefined,
      }
    );
    console.info(
      "[ap-tick] arrangement layers",
      JSON.stringify({
        jobId,
        projectId,
        layerCount: vocals.length,
        placements: placementLog.map((p) => ({
          type: p.type,
          startMs: p.startMs,
          taskId: p.taskId,
          title: p.title,
        })),
        diagnostics: vocalDiag,
      })
    );

    if (!vocals.length) {
      const diagHint = (vocalDiag || []).slice(0, 8).join(" | ");
      const detail =
        diagHint.includes("download_fail")
          ? "Vocal files are in the database but could not be downloaded from storage (check R2 env on the worker)."
          : diagHint.includes("no_usable_audio_path")
            ? "Recording rows exist but have no storage path — the take may not have finished uploading."
            : diagHint.includes("recordings=0")
              ? "No recording rows for this project in the database the worker uses."
              : "No usable vocal take after plan matching and download.";
      const errorMsg = `No saved vocal take found. ${detail}${diagHint ? ` [${diagHint}]` : ""}`;
      await patch("failed", 100, {
        error: errorMsg,
        vocalDiag,
      });
      await restoreProjectIfOwner();
      return { complete: false, error: errorMsg };
    }

    await report("analyzing");
    /**
     * Full engine only — fast path removed per product requirement.
     * Quality mix uses static vocal/beat balance without dynamic sidechain pump.
     */
    console.info(
      "[ap-tick] path",
      JSON.stringify({ jobId, path: "full", layers: vocals.length })
    );

    const mixPath = productionMixPath(userId, projectId, jobId, "wav");
    const masterPath = productionMasterPath(userId, projectId, jobId, "wav");
    let mp3Path: string | null = null;
    let engineVersion = "ap-full";
    let metaExtra: Record<string, unknown> = {
      vocal_layers: vocals.length,
      placements: placementLog,
    };

    const projectMeta =
      project && typeof (project as { metadata?: unknown }).metadata === "object"
        ? ((project as { metadata: Record<string, unknown> }).metadata || {})
        : {};
    const productionDirection =
      projectMeta.production_direction && typeof projectMeta.production_direction === "object"
        ? (projectMeta.production_direction as import("../direction/types").ProductionDirection)
        : null;

    const phased = await runFullProduceWithCheckpoints({
      jobId,
      projectId,
      userId,
      beatPath: beat.audio_path,
      vocals,
      genre: (() => {
        const g = (project as { genre?: unknown } | null)?.genre;
        if (typeof g === "string") return g;
        if (Array.isArray(g)) return g.filter((x) => typeof x === "string").join(" ");
        if (g && typeof g === "object" && typeof (g as { name?: string }).name === "string") {
          return (g as { name: string }).name;
        }
        return null;
      })(),
      productionDirection,
      // Real project tempo for the section map (run-full-phased / section-map fall back to 100).
      bpm: (() => {
        const raw = (project as { tempo?: unknown } | null)?.tempo;
        const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
        return Number.isFinite(n) && n > 0 ? n : null;
      })(),
      placementLog,
      report,
      patch,
    });
    if (!phased.complete) {
      if (phased.error) {
        console.error("[ap-tick] full engine error", phased.error);
        await restoreProjectIfOwner();
        return { complete: false, error: phased.error };
      }
      // Checkpoint saved — next worker poll resumes full engine.
      return { complete: false };
    }
    engineVersion = phased.engineVersion || "ap-full";
    mp3Path = phased.mp3Path ?? null;
    metaExtra = {
      ...metaExtra,
      ...(phased.metaExtra || {}),
    };

    // Cancelled or superseded while rendering: don't publish a version, count it toward the
    // free produces, or flip the job back to complete.
    if (!(await stillActive())) {
      console.info(
        "[ap-tick] job no longer active at export; skipping catalog + completion",
        JSON.stringify({ jobId, projectId })
      );
      return { complete: false, error: "Produce was cancelled or replaced by a newer run" };
    }

    // Catalog writes are best-effort — never fail a successful export over a songs row.
    // Every produce is its own song version: "<project title> V<n>" (n per project, produce order).
    let songVersion = 1;
    let songVersionLabel = versionLabel(1);
    {
      try {
        songVersion = await nextSongVersion(supabase, projectId);
      } catch (verErr) {
        console.warn("[ap-tick] next song version lookup failed", verErr);
      }
      songVersionLabel = versionLabel(songVersion);
      const projectTitle =
        typeof (project as { title?: unknown } | null)?.title === "string"
          ? ((project as { title: string }).title || "")
          : "";
      const { error: songErr } = await supabase.from("songs").insert({
        project_id: projectId,
        audio_path: masterPath,
        status: "ready",
        version: songVersion,
        metadata: {
          mode: "ap",
          provider: "ap-internal",
          engineVersion,
          ...metaExtra,
          job_id: jobId,
          version_label: songVersionLabel,
          version_title: versionTitle(projectTitle, songVersion),
        },
      });
      if (songErr) console.warn("[ap-tick] songs insert skipped", songErr.message || songErr);
    }

    {
      const { count } = await supabase
        .from("audio_versions")
        .select("*", { count: "exact", head: true })
        .eq("project_id", projectId)
        .eq("kind", "master");
      const nextVer = (count || 0) + 1;
      const { error: avErr } = await supabase.from("audio_versions").insert({
        project_id: projectId,
        kind: "master",
        version: nextVer,
        audio_path: masterPath,
        metadata: {
          mode: "ap",
          provider: "ap-internal",
          engineVersion,
          mix_storage_path: mixPath,
          master_mp3_path: mp3Path,
          vocal_layers: vocals.length,
          placements: placementLog,
        },
      });
      if (avErr) console.warn("[ap-tick] audio_versions insert skipped", avErr.message || avErr);
    }

    // Always mark complete after successful phased export (master is on R2).
    // Merge (don't replace) output_data, and only complete a still-live job.
    const { data: prevJob } = await supabase
      .from("jobs")
      .select("output_data")
      .eq("id", jobId)
      .maybeSingle();
    const prevOut =
      prevJob?.output_data && typeof prevJob.output_data === "object"
        ? (prevJob.output_data as Record<string, unknown>)
        : {};
    const { data: completedRows, error: completeErr } = await supabase
      .from("jobs")
      .update({
        status: "complete",
        stage: "complete",
        progress: 100,
        error: null,
        output_data: {
          ...prevOut,
          mode: "ap",
          provider: "ap-internal",
          engineVersion,
          mix_storage_path: mixPath,
          master_storage_path: masterPath,
          master_mp3_path: mp3Path,
          vocal_layers: vocals.length,
          placements: placementLog,
          ...metaExtra,
          song_version: songVersion,
          version_label: songVersionLabel,
        },
        completed_at: new Date().toISOString(),
      })
      .eq("id", jobId)
      .in("status", ["queued", "processing"])
      .select("id");
    if (!completeErr && (!completedRows || completedRows.length === 0)) {
      console.warn(
        "[ap-tick] job was cancelled/superseded during export; not marking complete",
        JSON.stringify({ jobId, projectId })
      );
      return { complete: false, error: "Produce was cancelled or replaced by a newer run" };
    }
    if (completeErr) {
      console.error("[ap-tick] failed to mark job complete", completeErr);
      await patch("failed", 100, {
        error: `Master exported but job status update failed: ${completeErr.message}`,
        master_storage_path: masterPath,
        mix_storage_path: mixPath,
      });
      return { complete: false, error: completeErr.message };
    }

    {
      const { error: projErr } = await supabase
        .from("projects")
        .update({ status: "complete" })
        .eq("id", projectId);
      if (projErr) console.warn("[ap-tick] project status complete failed", projErr.message || projErr);
    }
    console.info(
      "[ap-tick] PRODUCE COMPLETE",
      JSON.stringify({ jobId, projectId, masterPath, mp3Path, layers: vocals.length })
    );
    return { complete: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await patch("failed", 100, { error: msg });
    await restoreProjectIfOwner();
    return { complete: false, error: msg };
  }
}
