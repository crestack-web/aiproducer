import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { BOOTH_PLAN_SOURCES, CONSOLE_LOCK_MESSAGE, canAiPlanRun } from "@/lib/edit-ownership";
import { isDevMode } from "@/lib/env";
import { generateSongBlueprint, type AnalysisSnapshot } from "@/lib/blueprint";
import { listenToBeat } from "@/lib/beat-listen";
import { planProduction, toDbTaskType } from "@/lib/production-planner";
import {
  enhanceBlueprintWithMistral,
  isMistralConfigured,
} from "@/lib/ai/mistral-producer";
import { timeRangeToBarRange, parseTimeSignature } from "@/lib/audio/timing";

export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

const SESSION_READY_STATUSES = new Set([
  "blueprint_ready",
  "recording",
  "processing",
  "mixing",
  "mastering",
  "complete",
]);

function errMessage(e: unknown, fallback = "Analyze failed"): string {
  if (e instanceof Error && e.message) return e.message;
  if (e && typeof e === "object") {
    const o = e as { message?: string; error?: string; details?: string; hint?: string; code?: string };
    const parts = [o.message, o.error, o.details, o.hint, o.code].filter(
      (x): x is string => typeof x === "string" && x.length > 0
    );
    if (parts.length) return parts.join(" — ");
  }
  if (typeof e === "string" && e) return e;
  return fallback;
}

/** Shared plan generation for Booth + Console — planProduction() only; no parallel planner. */
export async function POST(_req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: project, error: pErr } = await supabase
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (pErr || !project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (!canAiPlanRun((project as { edit_mode?: string | null }).edit_mode)) {
    return NextResponse.json({ error: CONSOLE_LOCK_MESSAGE, edit_mode: "console" }, { status: 409 });
  }

  const { data: existingTasks } = await supabase
    .from("recording_tasks")
    .select("*")
    .eq("project_id", projectId)
    .order("start_ms", { ascending: true });

  if (
    existingTasks &&
    existingTasks.length > 0 &&
    SESSION_READY_STATUSES.has(project.status)
  ) {
    const { data: sections } = await supabase
      .from("song_sections")
      .select("*")
      .eq("project_id", projectId)
      .order("order_index", { ascending: true });

    if (project.status === "analyzing") {
      await supabase
        .from("projects")
        .update({ status: "blueprint_ready" })
        .eq("id", projectId);
    }

    return NextResponse.json({
      reused: true,
      analysis: null,
      song_blueprint: { sections: sections ?? [] },
      production_blueprint: { tasks: existingTasks },
      sections: sections ?? [],
      tasks: existingTasks,
      project_status:
        project.status === "analyzing" ? "blueprint_ready" : project.status,
      ai: { provider: "cached", model: null },
      dev_mode: isDevMode(),
    });
  }

  const { data: beat } = await supabase
    .from("beats")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!beat || beat.status !== "ready") {
    return NextResponse.json({ error: "Generate a beat first" }, { status: 400 });
  }

  const { data: analyzeJob, error: jobInsErr } = await supabase
    .from("jobs")
    .insert({
      project_id: projectId,
      type: "ANALYZE_BEAT",
      status: "processing",
      progress: 20,
      stage: "analyzing",
      started_at: new Date().toISOString(),
      attempts: 1,
    })
    .select()
    .single();

  if (jobInsErr || !analyzeJob) {
    console.error("analyze job insert", jobInsErr);
    return NextResponse.json(
      {
        error: `Could not start analyze job: ${errMessage(jobInsErr, "database error")}`,
      },
      { status: 500 }
    );
  }

  await supabase.from("projects").update({ status: "analyzing" }).eq("id", projectId);

  try {
    const canRun = isDevMode() || isMistralConfigured();
    if (!canRun) {
      await supabase
        .from("jobs")
        .update({
          status: "queued",
          stage: "queued",
          error:
            "Set DEV_MODE=true or MISTRAL_API_KEY so AP can build a plan.",
        })
        .eq("id", analyzeJob.id);

      await supabase.from("projects").update({ status: "beat_ready" }).eq("id", projectId);

      return NextResponse.json(
        {
          error:
            "Configure MISTRAL_API_KEY (preferred) or DEV_MODE=true for deterministic plans.",
          message:
            "Configure MISTRAL_API_KEY (preferred) or DEV_MODE=true for deterministic plans.",
          job_id: analyzeJob.id,
        },
        { status: 503 }
      );
    }

    const meta = (beat.metadata || {}) as {
      analysis?: { bpm_confidence?: number | null; method?: string | null };
    };
    const measuredDuration =
      beat.duration_ms && Number(beat.duration_ms) > 5000
        ? Number(beat.duration_ms)
        : null;
    const measuredBpm = beat.bpm ? Number(beat.bpm) : null;
    const hasAudioMeasure =
      Boolean(measuredDuration) ||
      (measuredBpm != null && (meta.analysis?.bpm_confidence ?? 0) > 0.15) ||
      beat.source === "upload";

    const analysis: AnalysisSnapshot = {
      duration_ms: measuredDuration ?? 180_000,
      bpm: measuredBpm ?? (project.tempo ? Number(project.tempo) : 90),
      key: beat.key ?? "A minor",
      source: hasAudioMeasure
        ? "audio_analysis"
        : isMistralConfigured()
          ? "mistral_producer"
          : "dev_mock",
    };

    await supabase
      .from("jobs")
      .update({
        status: "complete",
        progress: 100,
        stage: "complete",
        output_data: {
          ...analysis,
          bpm_confidence: meta.analysis?.bpm_confidence ?? null,
          analysis_method: meta.analysis?.method ?? null,
        },
        completed_at: new Date().toISOString(),
      })
      .eq("id", analyzeJob.id);

    const { data: bpJob, error: bpJobErr } = await supabase
      .from("jobs")
      .insert({
        project_id: projectId,
        type: "CREATE_BLUEPRINT",
        status: "processing",
        progress: 40,
        stage: "song_structure",
        started_at: new Date().toISOString(),
        attempts: 1,
      })
      .select()
      .single();

    if (bpJobErr || !bpJob) {
      throw new Error(`Could not start blueprint job: ${errMessage(bpJobErr)}`);
    }

    // Listen to the beat (energy per bar) so sections land where the beat changes.
    const heard = await listenToBeat((beat as { audio_path?: string | null }).audio_path, analysis.bpm);
    if (!measuredDuration && heard?.durationMs) analysis.duration_ms = heard.durationMs;
    const { sections: songSections, form: songForm } = generateSongBlueprint({
      genre: project.genre,
      mood: project.mood,
      bpm: analysis.bpm,
      durationMs: analysis.duration_ms,
      barEnergy: heard?.barEnergy ?? null,
    });

    // Only Booth-owned parts are replaced; Console tracks are never deleted by the AI.
    await supabase
      .from("recording_tasks")
      .delete()
      .eq("project_id", projectId)
      .in("plan_source", [...BOOTH_PLAN_SOURCES]);
    await supabase.from("song_sections").delete().eq("project_id", projectId);

    const bpmForBars = analysis.bpm ? Number(analysis.bpm) : null;
    const ts = parseTimeSignature(
      (project as { time_signature?: string }).time_signature ||
        (beat as { time_signature?: string }).time_signature ||
        "4/4"
    );

    const buildSectionRows = (includeBars: boolean) =>
      songSections.map((s) => {
        let start_bar: number | null = null;
        let end_bar: number | null = null;
        if (includeBars && bpmForBars && bpmForBars > 0) {
          try {
            const bars = timeRangeToBarRange(s.start_ms, s.end_ms, bpmForBars, ts);
            start_bar = bars.start_bar;
            end_bar = bars.end_bar;
          } catch {
            /* BPM invalid */
          }
        }
        const row: Record<string, unknown> = {
          project_id: projectId,
          type: s.type,
          label: s.label,
          start_ms: s.start_ms,
          end_ms: s.end_ms,
          order_index: s.order_index,
          energy: s.energy,
          metadata: {
            role: s.role,
            timed_from: analysis.source,
            bpm: analysis.bpm,
            start_bar,
            end_bar,
          },
        };
        if (includeBars) {
          row.start_bar = start_bar;
          row.end_bar = end_bar;
        }
        return row;
      });

    let insertedSections;
    {
      const withBars = buildSectionRows(true);
      const { data, error: sErr } = await supabase
        .from("song_sections")
        .insert(withBars)
        .select();

      if (sErr) {
        // Schema may be missing start_bar/end_bar if migration not applied yet
        const msg = errMessage(sErr);
        if (/start_bar|end_bar|column/i.test(msg)) {
          console.warn("song_sections insert with bars failed, retrying without", msg);
          const withoutBars = buildSectionRows(false);
          const retry = await supabase.from("song_sections").insert(withoutBars).select();
          if (retry.error || !retry.data) {
            throw retry.error || new Error("Failed to insert sections");
          }
          insertedSections = retry.data;
        } else {
          throw sErr;
        }
      } else if (!data) {
        throw new Error("Failed to insert sections");
      } else {
        insertedSections = data;
      }
    }

    const sectionByOrder = new Map(insertedSections.map((s) => [s.order_index, s]));

    await supabase
      .from("jobs")
      .update({ progress: 70, stage: "production_plan" })
      .eq("id", bpJob.id);

    const plannerInput = {
      genre: project.genre as string | null,
      mood: project.mood as string | null,
      bpm: analysis.bpm,
      sections: songSections.map((s) => ({
        type: s.type,
        label: s.label,
        start_ms: s.start_ms,
        end_ms: s.end_ms,
        order_index: s.order_index,
        energy: s.energy,
      })),
    };

    let production = planProduction(plannerInput);
    production.notes.unshift(...songForm.notes);

    if (isMistralConfigured()) {
      await supabase
        .from("jobs")
        .update({ progress: 85, stage: "mistral_producer" })
        .eq("id", bpJob.id);
      production = await enhanceBlueprintWithMistral(production, plannerInput);
    }

    const taskRows = production.tasks.map((t) => {
      const dbSec = sectionByOrder.get(t.section_order) as
        | { id?: string; start_bar?: number | null; end_bar?: number | null }
        | undefined;
      const recommendation = t.required ? "recommended" : "optional";
      return {
        project_id: projectId,
        section_id: dbSec?.id ?? null,
        type: toDbTaskType(t.type),
        title: t.title,
        instruction: t.instruction,
        reason: t.reason,
        start_ms: t.start_ms,
        end_ms: t.end_ms,
        // required never blocks produce — AI signal lives in recommendation
        required:
          Boolean(t.required) ||
          String(t.type || "").toUpperCase().includes("LEAD") ||
          String(t.type || "").toLowerCase() === "main",
        priority: t.priority,
        status: "pending",
        active: true,
        selected_in_plan: true,
        plan_source: "ai",
        recommendation,
        metadata: {
          ...t.metadata,
          section_label: t.section_label,
          section_type: t.section_type,
          production_type: t.type,
          depends_on_type: t.depends_on_type,
          start_bar: dbSec?.start_bar ?? null,
          end_bar: dbSec?.end_bar ?? null,
          timeline_start_ms: t.start_ms,
          timeline_end_ms: t.end_ms,
          ai_required_hint: t.required,
        },
      };
    });

    let insertedTasks;
    {
      const { data, error: tErr } = await supabase
        .from("recording_tasks")
        .insert(taskRows)
        .select();

      if (tErr) {
        const msg = errMessage(tErr);
        // Fallback if title/reason columns missing
        if (/title|reason|column|active|selected_in_plan|plan_source|recommendation/i.test(msg)) {
          console.warn("recording_tasks insert failed, retrying without new plan columns", msg);
          const minimal = taskRows.map((row) => {
            const {
              title: _t,
              reason: _r,
              active: _a,
              selected_in_plan: _s,
              plan_source: _p,
              recommendation: _rec,
              ...rest
            } = row as typeof row & Record<string, unknown>;
            return rest;
          });
          const retry = await supabase.from("recording_tasks").insert(minimal).select();
          if (retry.error) throw retry.error;
          insertedTasks = retry.data;
        } else {
          throw tErr;
        }
      } else {
        insertedTasks = data;
      }
    }

    const aiPlanSnapshot = {
      version: 1,
      created_at: new Date().toISOString(),
      energy_curve: production.energy_curve,
      notes: production.notes,
      tasks: (insertedTasks || []).map((t: Record<string, unknown>) => ({
        id: t.id,
        type: t.type,
        title: t.title,
        instruction: t.instruction,
        reason: t.reason,
        start_ms: t.start_ms,
        end_ms: t.end_ms,
        section_id: t.section_id,
        priority: t.priority,
        recommendation: t.recommendation,
        metadata: t.metadata,
      })),
    };

    const prevMeta =
      project.metadata && typeof project.metadata === "object"
        ? (project.metadata as Record<string, unknown>)
        : {};

    await supabase
      .from("projects")
      .update({
        status: "blueprint_ready",
        tempo: analysis.bpm ? Math.round(Number(analysis.bpm)) : project.tempo,
        metadata: {
          ...prevMeta,
          plan_mode: "ai",
          ai_plan: aiPlanSnapshot,
        },
      })
      .eq("id", projectId);

    await supabase
      .from("jobs")
      .update({
        status: "complete",
        progress: 100,
        stage: "complete",
        output_data: {
          section_count: insertedSections.length,
          task_count: insertedTasks?.length ?? 0,
          energy_curve: production.energy_curve,
          planner_notes: production.notes,
          analysis,
        },
        completed_at: new Date().toISOString(),
      })
      .eq("id", bpJob.id);

    return NextResponse.json({
      reused: false,
      analysis,
      song_blueprint: { sections: insertedSections },
      production_blueprint: {
        energy_curve: production.energy_curve,
        notes: production.notes,
        tasks: insertedTasks,
      },
      sections: insertedSections,
      tasks: insertedTasks,
      project_status: "blueprint_ready",
      ai: {
        provider: isMistralConfigured() ? "mistral" : "deterministic",
        model: isMistralConfigured()
          ? process.env.MISTRAL_MODEL || "mistral-small-latest"
          : null,
      },
      dev_mode: isDevMode(),
      jobs: { analyze: analyzeJob.id, blueprint: bpJob.id },
    });
  } catch (e) {
    const msg = errMessage(e, "Analyze failed");
    console.error("analyze", e);
    await supabase
      .from("jobs")
      .update({ status: "failed", error: msg, completed_at: new Date().toISOString() })
      .eq("id", analyzeJob.id);
    await supabase.from("projects").update({ status: "failed" }).eq("id", projectId);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
