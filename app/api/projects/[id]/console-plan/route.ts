import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { isBoothOwned, isConsoleOwned, normalizeEditMode, taskPlanSource } from "@/lib/edit-ownership";
import { generateSongBlueprint } from "@/lib/blueprint";
import { listenToBeat } from "@/lib/beat-listen";
import { MIN_SECTION_MS } from "@/lib/song-form";
import { planProduction, toDbTaskType } from "@/lib/production-planner";
import { enhanceBlueprintWithMistral, isMistralConfigured } from "@/lib/ai/mistral-producer";
import { compactConsolePlan, type ConsolePlanSection, type ConsolePlanSourceTask } from "@/lib/console-plan-compact";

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
 * Creates at most three empty, Console-owned tracks (Lead vocal, Chorus double, Ad-libs)
 * that span the song, with the plan's per-section guidance kept on the lead track. The
 * section-level plan (same planner as Booth + optional Mistral) is compacted with
 * compactConsolePlan so artists aren't handed 20+ lanes.
 * Never touches Booth-owned parts. Never runs if Console already has parts, unless every
 * Console part is an empty plan part and ?replace=1 is passed (then those are retired and
 * the compact plan is built).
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
    const replace = new URL(req.url).searchParams.get("replace") === "1";
    if (!replace) {
      return NextResponse.json({ already: true, created: 0, tasks: consoleParts });
    }
    // Only empty AP plan parts may be replaced; anything recorded or made by hand stays.
    const ids = consoleParts.map((t) => t.id);
    const { data: withTakes } = await supabase
      .from("recordings")
      .select("task_id")
      .in("task_id", ids)
      .limit(1000);
    const recorded = new Set(((withTakes || []) as Array<{ task_id: string }>).map((r) => r.task_id));
    const isPlanPart = (t: Row) => {
      const meta = (t.metadata && typeof t.metadata === "object" ? t.metadata : {}) as Record<string, unknown>;
      return meta.console_plan === true || Boolean(meta.from_booth_task_id);
    };
    const emptyPlanParts = consoleParts.filter((t) => !recorded.has(t.id) && isPlanPart(t));
    if (emptyPlanParts.length !== consoleParts.length) {
      return NextResponse.json(
        {
          already: true,
          created: 0,
          tasks: consoleParts,
          error: "Some tracks already have recordings or were added by you, so the plan was left as is.",
        },
        { status: 409 }
      );
    }
    const { error: retireErr } = await supabase
      .from("recording_tasks")
      .update({ status: "skipped", active: false })
      .in(
        "id",
        emptyPlanParts.map((t) => t.id)
      );
    if (retireErr) return NextResponse.json({ error: retireErr.message }, { status: 500 });
  }

  const { data: sectionRows } = await supabase
    .from("song_sections")
    .select("*")
    .eq("project_id", projectId)
    .order("order_index", { ascending: true });
  const knownSections = ((sectionRows || []) as Array<Record<string, unknown>>).map((s) => ({
    id: (s.id as string) ?? null,
    type: String(s.type || ""),
    label: String(s.label || ""),
    start_ms: Number(s.start_ms) || 0,
    end_ms: Number(s.end_ms) || 0,
    order_index: Number(s.order_index) || 0,
  })) as ConsolePlanSection[];

  const toRows = (
    parts: ReturnType<typeof compactConsolePlan>,
    extraMeta: Record<string, unknown>
  ): Record<string, unknown>[] =>
    parts.map((p) => ({
      project_id: projectId,
      section_id: p.section_id,
      type: p.type,
      title: p.title,
      instruction: p.instruction,
      reason: p.reason,
      start_ms: Math.max(0, Math.round(p.start_ms)),
      end_ms: Math.max(Math.round(p.start_ms) + 1000, Math.round(p.end_ms)),
      required: p.required,
      priority: p.priority,
      status: "pending",
      active: true,
      selected_in_plan: true,
      plan_source: "console",
      recommendation: p.required ? "recommended" : "optional",
      metadata: { ...p.metadata, ...extraMeta, plan_source: "console", console_plan: true, compact_plan: true },
    }));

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
    const boothTasks: ConsolePlanSourceTask[] = boothPlan.map((t) => ({
      type: String(t.type || "lead"),
      title: t.title ?? null,
      instruction: t.instruction ?? null,
      start_ms: Number(t.start_ms) || 0,
      end_ms: Number(t.end_ms) || (Number(t.start_ms) || 0) + 8000,
    }));
    rows = toRows(compactConsolePlan({ tasks: boothTasks, sections: knownSections }), {
      from_booth_task_ids: boothPlan.map((t) => t.id),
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

    let sections = (sectionRows || []) as Array<{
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
    const planSections: ConsolePlanSection[] = sections.map((s) => ({
      id: s.id ?? byOrder.get(s.order_index)?.id ?? null,
      type: s.type,
      label: s.label,
      start_ms: Number(s.start_ms) || 0,
      end_ms: Number(s.end_ms) || 0,
      order_index: s.order_index,
    }));
    rows = toRows(
      compactConsolePlan({
        tasks: production.tasks.map((t) => ({
          type: toDbTaskType(t.type),
          title: t.title,
          instruction: t.instruction,
          start_ms: t.start_ms,
          end_ms: t.end_ms,
          section_label: t.section_label,
          section_type: t.section_type,
        })),
        sections: planSections,
      }),
      { planned_parts: production.tasks.length }
    );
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
