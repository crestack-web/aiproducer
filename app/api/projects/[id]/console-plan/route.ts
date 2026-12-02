import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { isBoothOwned, isConsoleOwned, normalizeEditMode, taskPlanSource } from "@/lib/edit-ownership";
import { generateSongBlueprint } from "@/lib/blueprint";
import { listenToBeat } from "@/lib/beat-listen";
import { MIN_SECTION_MS } from "@/lib/song-form";
import { planProduction, toDbTaskType } from "@/lib/production-planner";
import { enhanceBlueprintWithMistral, isMistralConfigured } from "@/lib/ai/mistral-producer";

export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

type Row = Record<string, unknown> & {
  id: string;
  type?: string | null;
  title?: string | null;
  instruction?: string | null;
  reason?: string | null;
  start_ms?: number | null;
  end_ms?: number | null;
  section_id?: string | null;
  priority?: number | null;
  required?: boolean | null;
  status?: string | null;
  active?: boolean | null;
  selected_in_plan?: boolean | null;
  plan_source?: string | null;
  metadata?: unknown;
};

/** Insert Console-owned parts; retry without newer optional columns on older DBs. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function insertParts(supabase: any, rows: Record<string, unknown>[]) {
  const first = await supabase.from("recording_tasks").insert(rows).select();
  if (!first.error) return first.data as Row[];
  const msg = String(first.error?.message || "");
  if (!/title|reason|column|active|selected_in_plan|plan_source|recommendation|schema/i.test(msg)) throw first.error;
  const minimal = rows.map((r) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { title, reason, active, selected_in_plan, plan_source, recommendation, ...rest } = r;
    return rest;
  });
  const retry = await supabase.from("recording_tasks").insert(minimal).select();
  if (retry.error) throw retry.error;
  return retry.data as Row[];
}

/**
 * POST — build a recording plan inside Console.
 * Creates empty, Console-owned tracks (one per planned part) with the plan's guidance,
 * so the artist can select a track and record straight into it.
 * Uses the same planner as Booth (planProduction + optional Mistral). Never touches
 * Booth-owned parts and never runs if Console already has parts (unless they are all empty
 * plan parts and ?replace=1 is passed).
 */
export async function POST(req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: project } = await supabase
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!project) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (normalizeEditMode((project as { edit_mode?: string | null }).edit_mode) !== "console") {
    return NextResponse.json({ error: "Open this song in Console first" }, { status: 409 });
  }

  const { data: allTasks, error: tErr } = await supabase
    .from("recording_tasks")
    .select("*")
    .eq("project_id", projectId)
    .order("start_ms", { ascending: true });
  if (tErr) return NextResponse.json({ error: tErr.message }, { status: 500 });
  const tasks = (allTasks || []) as Row[];
  const consoleParts = tasks.filter((t) => {
    if (!isConsoleOwned(taskPlanSource(t))) return false;
    const st = String(t.status || "").toLowerCase();
    return st !== "skipped" && st !== "cancelled" && t.active !== false;
  });
  if (consoleParts.length > 0) {
    return NextResponse.json({ already: true, created: 0, tasks: consoleParts });
  }

  // 1) A Booth plan already exists (made before the hand-off): bring its parts over as empty tracks.
  const boothPlan = tasks.filter((t) => {
    if (!isBoothOwned(taskPlanSource(t))) return false;
    const st = String(t.status || "").toLowerCase();
    return st !== "skipped" && st !== "cancelled" && t.selected_in_plan !== false && t.active !== false;
  });

  let rows: Record<string, unknown>[] = [];
  let source: "booth_plan" | "planner" = "planner";
  if (boothPlan.length > 0) {
    source = "booth_plan";
    rows = boothPlan.map((t) => {
      const meta = (t.metadata && typeof t.metadata === "object" ? t.metadata : {}) as Record<string, unknown>;
      return {
        project_id: projectId,
        section_id: t.section_id ?? null,
        type: t.type || "lead",
        title: t.title || null,
        instruction: t.instruction || null,
        reason: t.reason || null,
        start_ms: t.start_ms ?? 0,
        end_ms: t.end_ms ?? (Number(t.start_ms) || 0) + 8000,
        required: Boolean(t.required),
        priority: t.priority ?? 0,
        status: "pending",
        active: true,
        selected_in_plan: true,
        plan_source: "console",
        metadata: { ...meta, plan_source: "console", console_plan: true, from_booth_task_id: t.id },
      };
    });
  } else {
    // 2) No plan yet: build one from the beat, same engine as Booth.
    const { data: beat } = await supabase
      .from("beats")
      .select("*")
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!beat) return NextResponse.json({ error: "Add a beat first" }, { status: 400 });
    const bpm = beat.bpm ? Number(beat.bpm) : project.tempo ? Number(project.tempo) : 90;
    const heard = await listenToBeat((beat as { audio_path?: string | null }).audio_path, bpm);
    const durationMs =
      beat.duration_ms && Number(beat.duration_ms) > 5000
        ? Number(beat.duration_ms)
        : heard?.durationMs && heard.durationMs > 5000
          ? heard.durationMs
          : 180_000;

    const { data: existingSections } = await supabase
      .from("song_sections")
      .select("*")
      .eq("project_id", projectId)
      .order("order_index", { ascending: true });

    let sections = (existingSections || []) as Array<{
      id?: string;
      type: string;
      label: string;
      start_ms: number;
      end_ms: number;
      order_index: number;
      energy?: string | null;
    }>;
    // Sections from the old weight-split planner can be a few seconds long; rebuild
    // them on the bar grid (nothing is recorded against them on this path).
    const tooShort =
      sections.length > 1 && sections.some((s) => Number(s.end_ms) - Number(s.start_ms) < MIN_SECTION_MS * 0.9);
    let persistSections = true;
    if (tooShort) {
      const del = await supabase.from("song_sections").delete().eq("project_id", projectId);
      // If old rows can't be removed, still plan on the new grid but don't save duplicates.
      if (del.error) persistSections = false;
      sections = [];
    }
    if (sections.length === 0) {
      const generated = generateSongBlueprint({
        genre: project.genre,
        mood: project.mood,
        bpm,
        durationMs,
        barEnergy: heard?.barEnergy ?? null,
      }).sections;
      const ins = !persistSections
        ? { data: null }
        : await supabase
        .from("song_sections")
        .insert(
          generated.map((s) => ({
            project_id: projectId,
            type: s.type,
            label: s.label,
            start_ms: s.start_ms,
            end_ms: s.end_ms,
            order_index: s.order_index,
            energy: s.energy,
            metadata: { role: s.role, bpm, bars: s.bars ?? null, start_bar: s.start_bar ?? null, timed_from: heard ? "console_plan_listened" : "console_plan" },
          }))
        )
        .select();
      sections = (ins.data as typeof sections) || generated.map((s) => ({ ...s }));
    }
    const byOrder = new Map(sections.map((s) => [s.order_index, s]));
    const plannerInput = {
      genre: project.genre as string | null,
      mood: project.mood as string | null,
      bpm,
      sections: sections.map((s) => ({
        type: s.type,
        label: s.label,
        start_ms: s.start_ms,
        end_ms: s.end_ms,
        order_index: s.order_index,
        energy: s.energy ?? null,
      })),
    };
    let production = planProduction(plannerInput);
    if (isMistralConfigured()) {
      try {
        production = await enhanceBlueprintWithMistral(production, plannerInput);
      } catch {
        /* deterministic plan is fine */
      }
    }
    rows = production.tasks.map((t) => ({
      project_id: projectId,
      section_id: byOrder.get(t.section_order)?.id ?? null,
      type: toDbTaskType(t.type),
      title: t.title,
      instruction: t.instruction,
      reason: t.reason,
      start_ms: t.start_ms,
      end_ms: t.end_ms,
      required: Boolean(t.required),
      priority: t.priority,
      status: "pending",
      active: true,
      selected_in_plan: true,
      plan_source: "console",
      recommendation: t.required ? "recommended" : "optional",
      metadata: {
        ...t.metadata,
        plan_source: "console",
        console_plan: true,
        section_label: t.section_label,
        section_type: t.section_type,
        production_type: t.type,
      },
    }));
  }

  if (rows.length === 0) return NextResponse.json({ error: "The plan came back empty" }, { status: 500 });
  try {
    const created = await insertParts(supabase, rows);
    return NextResponse.json({ created: created.length, source, tasks: created });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String((e as { message?: string })?.message || "Could not create plan tracks");
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
