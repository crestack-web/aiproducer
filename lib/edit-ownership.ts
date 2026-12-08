/**
 * Booth ⇄ Console ownership rules.
 *
 * A song starts in Booth (edit_mode = 'booth'). "Open in Console" is a one-way
 * hand-off: Booth takes are copied to Console-owned parts and edit_mode flips
 * to 'console'. From then on the AI plan never edits that song again.
 *
 * Every recording_tasks row has an owner, derived from plan_source:
 *   Booth   → ai | restored_ai | artist   (default 'ai')
 *   Console → console | scratch
 */

export type EditMode = "booth" | "console";
export type PartOwner = "booth" | "console";

export const BOOTH_PLAN_SOURCES = ["ai", "restored_ai", "artist"] as const;
export const CONSOLE_PLAN_SOURCES = ["console", "scratch"] as const;

export function normalizeEditMode(value: unknown): EditMode {
  return String(value || "").toLowerCase() === "console" ? "console" : "booth";
}

/** Missing plan_source counts as Booth: the column defaults to 'ai'. */
export function partOwner(planSource: unknown): PartOwner {
  const src = String(planSource || "").toLowerCase();
  return (CONSOLE_PLAN_SOURCES as readonly string[]).includes(src) ? "console" : "booth";
}

export function isBoothOwned(planSource: unknown): boolean {
  return partOwner(planSource) === "booth";
}

export function isConsoleOwned(planSource: unknown): boolean {
  return partOwner(planSource) === "console";
}

/**
 * Mark tasks created by Console in both ownership locations. The metadata fallback
 * keeps them visible on databases that predate the plan_source column.
 */
export function consoleOwnedTaskFields(metadata: Record<string, unknown> = {}): {
  plan_source: "console";
  metadata: Record<string, unknown>;
} {
  return {
    plan_source: "console",
    metadata: { ...metadata, plan_source: "console" },
  };
}

/** Read a task's plan_source from the column, falling back to metadata. */
export function taskPlanSource(task: {
  plan_source?: string | null;
  metadata?: unknown;
}): string | null {
  if (task.plan_source) return task.plan_source;
  const meta = (task.metadata || {}) as Record<string, unknown>;
  return typeof meta.plan_source === "string" ? meta.plan_source : null;
}

/** The AI plan / analyze routes may run only while Booth owns the song. */
export function canAiPlanRun(editMode: unknown): boolean {
  return normalizeEditMode(editMode) === "booth";
}

/** The AI plan may change a part only if Booth owns the song AND the part. */
export function canAiPlanTouch(editMode: unknown, planSource: unknown): boolean {
  return canAiPlanRun(editMode) && isBoothOwned(planSource);
}

/** Console may change a part only once it owns the song AND the part. */
export function canConsoleTouch(editMode: unknown, planSource: unknown): boolean {
  return normalizeEditMode(editMode) === "console" && isConsoleOwned(planSource);
}

/** Keep only the parts the AI plan is allowed to change. */
export function filterAiTouchable<T extends { plan_source?: string | null; metadata?: unknown }>(
  editMode: unknown,
  tasks: T[]
): T[] {
  return tasks.filter((t) => canAiPlanTouch(editMode, taskPlanSource(t)));
}

export type ProduceOwnershipTask = {
  id: string;
  plan_source?: string | null;
  metadata?: unknown;
};

export type ProduceOwnershipResult<T> = {
  /** Tasks Produce may use. */
  kept: T[];
  /** Booth-owned tasks dropped because the song is owned by Console. */
  excluded: T[];
  excludedIds: Set<string>;
  diagnostics: string[];
};

/**
 * Produce membership by owner.
 *
 * Open in Console copies Booth parts to new Console-owned parts and leaves the Booth
 * originals untouched (still selected / active / completed). Console only shows and
 * edits Console-owned parts, so once a song is in Console, Produce must use only
 * Console-owned parts too; otherwise the hidden Booth originals come back in the
 * produced song after the artist deleted their Console copies.
 *
 * Booth-mode songs are unchanged (every task is kept).
 * When the plan_source column was not loaded at all (older schema select) and the
 * metadata carries no plan_source, ownership is unknown: the task is kept (never drop
 * audio on a guess) and counted in the diagnostics.
 */
export function partitionTasksForProduce<T extends ProduceOwnershipTask>(
  editMode: unknown,
  tasks: T[]
): ProduceOwnershipResult<T> {
  const mode = normalizeEditMode(editMode);
  const diagnostics: string[] = [`produce_edit_mode=${mode}`];
  if (mode !== "console") {
    return { kept: [...tasks], excluded: [], excludedIds: new Set<string>(), diagnostics };
  }
  const kept: T[] = [];
  const excluded: T[] = [];
  let unknownOwner = 0;
  for (const t of tasks) {
    const hasColumn = Object.prototype.hasOwnProperty.call(t, "plan_source");
    const src = taskPlanSource(t);
    if (!hasColumn && src == null) {
      unknownOwner += 1;
      kept.push(t);
      continue;
    }
    if (isConsoleOwned(src)) {
      kept.push(t);
    } else {
      excluded.push(t);
      diagnostics.push(
        `excluded_booth_owned_in_console task=${t.id} plan_source=${src ?? "ai(default)"}`
      );
    }
  }
  if (unknownOwner > 0) {
    diagnostics.push(`ownership_unknown_kept=${unknownOwner} (plan_source not loaded)`);
  }
  if (excluded.length > 0) {
    diagnostics.push(`excluded_booth_owned_total=${excluded.length}`);
  }
  return {
    kept,
    excluded,
    excludedIds: new Set<string>(excluded.map((t) => t.id)),
    diagnostics,
  };
}

export const CONSOLE_LOCK_MESSAGE =
  "This song is being edited in Console. The AI plan no longer changes it.";
