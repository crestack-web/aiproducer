/**
 * Console recording plan — keep it small.
 *
 * The section-by-section planner (lib/production-planner.ts) suits Booth's one-step-at-a-time
 * flow, but in Console every planned part becomes its own track: a 2-3 minute song came out
 * as 20+ lanes (a lead per section, plus doubles, harmonies, ad-libs, whispers and hums),
 * which buries the artist before they sing a note.
 *
 * Console instead gets at most three role-based tracks that span the song:
 *   1. Lead vocal   — always; the whole vocal part of the song, recorded section by section
 *   2. Chorus double — only when the song has a chorus (or the plan asked for stacks)
 *   3. Ad-libs       — only when the plan asked for ad-lib / texture colour
 * Per-section guidance is kept on the lead track (metadata.sections) instead of extra lanes.
 * Artists can still add any other part with "Add track".
 */

export const CONSOLE_PLAN_MAX_TRACKS = 3;

export type ConsolePlanSection = {
  id?: string | null;
  type: string;
  label: string;
  start_ms: number;
  end_ms: number;
  order_index: number;
};

export type ConsolePlanSourceTask = {
  type: string;
  title?: string | null;
  instruction?: string | null;
  start_ms: number;
  end_ms: number;
  section_label?: string | null;
  section_type?: string | null;
};

export type ConsolePlanPart = {
  role: "lead" | "double" | "adlib";
  type: "lead" | "double" | "adlib";
  title: string;
  instruction: string;
  reason: string;
  start_ms: number;
  end_ms: number;
  required: boolean;
  priority: number;
  section_id: string | null;
  metadata: Record<string, unknown>;
};

const STACK_TYPES = new Set([
  "double",
  "high_harmony",
  "low_harmony",
  "background",
  "sustain",
  "call_response",
  "emotional_take",
]);
const COLOUR_TYPES = new Set(["adlib", "whisper", "hum", "texture", "chant", "spoken"]);
const NO_LEAD_SECTIONS = new Set(["intro", "outro"]);

function norm(t: string | null | undefined): string {
  return String(t || "").toLowerCase().replace(/-/g, "_").trim();
}

function span(items: Array<{ start_ms: number; end_ms: number }>): { start: number; end: number } | null {
  const ok = items.filter((x) => Number.isFinite(x.start_ms) && Number.isFinite(x.end_ms) && x.end_ms > x.start_ms);
  if (!ok.length) return null;
  return {
    start: Math.min(...ok.map((x) => Number(x.start_ms))),
    end: Math.max(...ok.map((x) => Number(x.end_ms))),
  };
}

function isChorus(type: string, label: string): boolean {
  const t = norm(type);
  const l = String(label || "").toLowerCase();
  return t === "chorus" || t === "hook" || l.includes("chorus") || l.includes("hook");
}

/** Turn a section-level plan (Booth / planner / Mistral) into at most three Console tracks. */
export function compactConsolePlan(input: {
  tasks: ConsolePlanSourceTask[];
  sections: ConsolePlanSection[];
}): ConsolePlanPart[] {
  const sections = [...(input.sections || [])].sort((a, b) => a.order_index - b.order_index);
  const tasks = input.tasks || [];

  const leadTasks = tasks.filter((t) => norm(t.type) === "lead");
  const stackTasks = tasks.filter((t) => STACK_TYPES.has(norm(t.type)));
  const colourTasks = tasks.filter((t) => COLOUR_TYPES.has(norm(t.type)));

  const vocalSections = sections.filter((s) => !NO_LEAD_SECTIONS.has(norm(s.type)));
  const leadSpan =
    span(leadTasks) ||
    span(vocalSections) ||
    span(sections) ||
    span(tasks);
  if (!leadSpan) return [];

  // Section guide for the lead lane (the timeline already shows these markers).
  const guideFrom = vocalSections.length ? vocalSections : sections;
  const leadGuide = guideFrom.map((s) => {
    const fromPlan = leadTasks.find(
      (t) => t.start_ms < s.end_ms && t.end_ms > s.start_ms && t.instruction
    );
    return {
      label: s.label,
      type: s.type,
      start_ms: s.start_ms,
      end_ms: s.end_ms,
      instruction: fromPlan?.instruction || null,
    };
  });

  const parts: ConsolePlanPart[] = [
    {
      role: "lead",
      type: "lead",
      title: "Lead vocal",
      instruction:
        "Sing the main melody. Go one section at a time using the markers on the timeline. You can stop, retake and pick up anywhere.",
      reason: "This is the core performance. Everything else in the song is built around it.",
      start_ms: leadSpan.start,
      end_ms: leadSpan.end,
      required: true,
      priority: 1000,
      section_id: vocalSections[0]?.id ?? sections[0]?.id ?? null,
      metadata: {
        console_plan_role: "lead",
        production_type: "LEAD",
        layer_role: "lead",
        category: "song_section",
        sections: leadGuide,
      },
    },
  ];

  const choruses = sections.filter((s) => isChorus(s.type, s.label));
  if (choruses.length > 0 || stackTasks.length > 0) {
    const chorusSpan = span(choruses) || span(stackTasks);
    if (chorusSpan) {
      parts.push({
        role: "double",
        type: "double",
        title: "Chorus double",
        instruction:
          "Once the lead feels right, sing the chorus again a little softer than your lead. It makes the hook sound bigger.",
        reason: "A second pass on the hook makes it feel wider and more finished.",
        start_ms: chorusSpan.start,
        end_ms: chorusSpan.end,
        required: false,
        priority: 900,
        section_id: choruses[0]?.id ?? null,
        metadata: {
          console_plan_role: "double",
          production_type: "DOUBLE",
          layer_role: "double",
          category: "production_layer",
          depends_on_lead: true,
          sections: choruses.map((s) => ({ label: s.label, type: s.type, start_ms: s.start_ms, end_ms: s.end_ms })),
        },
      });
    }
  }

  if (colourTasks.length > 0 && parts.length < CONSOLE_PLAN_MAX_TRACKS) {
    parts.push({
      role: "adlib",
      type: "adlib",
      title: "Ad-libs",
      instruction:
        "Optional. Add short reactions in the gaps between your lines after the lead is done. Less is more.",
      reason: "A few ad-libs add personality without crowding the lead.",
      start_ms: leadSpan.start,
      end_ms: leadSpan.end,
      required: false,
      priority: 800,
      section_id: null,
      metadata: {
        console_plan_role: "adlib",
        production_type: "ADLIB",
        layer_role: "adlib",
        category: "production_layer",
        depends_on_lead: true,
      },
    });
  }

  return parts.slice(0, CONSOLE_PLAN_MAX_TRACKS);
}
