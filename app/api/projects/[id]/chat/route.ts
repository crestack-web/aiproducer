import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/rate-limit";
import { getProduceQuota } from "@/lib/produce-quota";
import { getCreditWallet } from "@/lib/credits/wallet";
import {
  getBeatGenQuota,
  BEAT_CREDIT_COST,
} from "@/lib/music-generation/beat-quota-core";
import { apChat, isApModelConfigured } from "@/lib/providers/ap-model";
import {
  mergeProductionDirection,
  validateDirection,
  type ProductionDirection,
} from "@/lib/ap-engine/direction";
import type {
  ApChatAction,
  ApChatContext,
  ApChatPlan,
  ApChatRequest,
  ApChatSectionRef,
  ApChatTrackRef,
  ApChatTurn,
} from "@/lib/ap-chat/types";
import { routeChatMessage } from "@/lib/ap-chat/router";
import {
  validateChatActions,
  quoteCost,
  needsConfirmation,
} from "@/lib/ap-chat/validate";
import { buildChatContext, suggestionsForContext } from "@/lib/ap-chat/context";
import {
  RECORDING_SELECT_CANDIDATES,
  buildVocalInventory,
  clipReferencedRecordingIds,
} from "@/lib/ap-chat/vocal-inventory";
import { needsListening, listeningCacheKey, audioModel } from "@/lib/ap-chat/listening";
import { listenToAudio, type ListenTarget } from "@/lib/ap-chat/listen-server";
import { isStoragePath } from "@/lib/storage";
import {
  buildChatSystemPrompt,
  buildChatUserPrompt,
  parseModelPlan,
  fallbackPlan,
  sanitizeReplyAgainstContext,
} from "@/lib/ap-chat/llm";

type Ctx = { params: Promise<{ id: string }> };

export const maxDuration = 60;

/**
 * AP Chat — POST/GET /api/projects/:id/chat
 *
 * Owner-only (collaborators get the same honest 404 as produce/beat).
 * Context is built entirely server-side: project row, active beat,
 * sections, recording tasks + takes, produce/beat quotas, credit balance
 * and entitlement flags. Client-supplied tracks/sections/selection are
 * merged only for labels, and only when their ids exist in server rows
 * (Console track ids are recording_task ids; the beat track is "beat").
 * Client metadata is never accepted.
 *
 * Confirm contract (for the UI):
 *  - Safe, free, reversible server actions (direction bias, rename,
 *    save_lyrics) are executed immediately by this route, even when the
 *    same plan also contains spending work awaiting confirmation. Their
 *    labels come back in `executedLabels`; the client must NOT re-run
 *    them. Direction is a reversible bias for the next Produce, so
 *    holding it hostage to a credit confirm would only lose intent.
 *  - Spending/destructive actions (generate_beat, produce,
 *    unlock_download) are NEVER executed here. When
 *    `plan.needsConfirmation` is true the client shows `plan.cost` and,
 *    only on confirm, runs those actions through the existing endpoints
 *    (generate-beat / produce / unlock-with-credits), so every quota,
 *    credit and entitlement check still applies exactly as in the
 *    button flows. No re-POST to this route is needed to confirm.
 *  - Remaining client actions (daw, tweak, tweak_undo, download,
 *    vocal_guidance) are executed by the client straight away.
 *
 * Transcript lives in metadata.ap_chat = { turns (capped 40), lastTarget,
 * updatedAt }, written via the service client merged over a fresh read of
 * metadata so entitlement keys (download_unlocked, session_paid, …) are
 * preserved untouched.
 */

const MAX_MESSAGE_CHARS = 4000;
const MAX_TURNS = 40;
const MAX_LYRICS_CHARS = 8000;
const HISTORY_TURNS_FOR_MODEL = 8;

type Row = Record<string, unknown>;
type Service = ReturnType<typeof createServiceClient>;

function asRecord(v: unknown): Row {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

type StoredChat = { turns: ApChatTurn[]; lastTarget: string | null };

function readStoredChat(metadata: Row): StoredChat {
  const raw = asRecord(metadata.ap_chat);
  const turns: ApChatTurn[] = Array.isArray(raw.turns)
    ? raw.turns
        .filter(
          (t): t is Row =>
            Boolean(t) &&
            typeof t === "object" &&
            ((t as Row).role === "user" || (t as Row).role === "ap") &&
            typeof (t as Row).text === "string"
        )
        .map((t) => ({
          role: t.role as "user" | "ap",
          text: String(t.text).slice(0, MAX_MESSAGE_CHARS),
          at: typeof t.at === "string" ? t.at : new Date(0).toISOString(),
          ...(typeof t.outcome === "string"
            ? { outcome: t.outcome as ApChatTurn["outcome"] }
            : {}),
          ...(Array.isArray(t.actionLabels)
            ? {
                actionLabels: t.actionLabels
                  .filter((l): l is string => typeof l === "string")
                  .slice(0, 12),
              }
            : {}),
        }))
        .slice(-MAX_TURNS)
    : [];
  return { turns, lastTarget: str(raw.lastTarget)?.slice(0, 120) ?? null };
}

type LoadedProject = {
  project: Row;
  metadata: Row;
  stored: StoredChat;
};

/** Owner-only load. Returns null for missing project AND non-owner (404). */
async function loadOwnedProject(
  service: Service,
  projectId: string,
  userId: string
): Promise<LoadedProject | null> {
  const { data, error } = await service
    .from("projects")
    .select("id, user_id, title, genre, mood, tempo, status, metadata")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error("[ap-chat] load project", error.message);
    return null;
  }
  if (!data) return null;
  const project = data as Row;
  const metadata = asRecord(project.metadata);
  return { project, metadata, stored: readStoredChat(metadata) };
}

type ClientHints = {
  selectedTrackId: string | null;
  selectedSectionLabel: string | null;
  tracks: ApChatTrackRef[];
  sections: ApChatSectionRef[];
};

const EMPTY_HINTS: ClientHints = {
  selectedTrackId: null,
  selectedSectionLabel: null,
  tracks: [],
  sections: [],
};

/** Sanitise client hints; ids are re-validated against server rows later. */
function sanitizeHints(body: Partial<ApChatRequest>): ClientHints {
  const tracks: ApChatTrackRef[] = Array.isArray(body.tracks)
    ? body.tracks
        .filter((t) => t && typeof t.id === "string" && t.id.length <= 100)
        .slice(0, 64)
        .map((t) => ({
          id: t.id,
          label: typeof t.label === "string" ? t.label.slice(0, 120) : t.id,
          kind: t.kind === "beat" ? ("beat" as const) : ("vocal" as const),
        }))
    : [];
  const sections: ApChatSectionRef[] = Array.isArray(body.sections)
    ? body.sections
        .filter((s) => s && typeof s.id === "string" && s.id.length <= 100)
        .slice(0, 64)
        .map((s) => ({
          id: s.id,
          label: typeof s.label === "string" ? s.label.slice(0, 120) : "",
          type: typeof s.type === "string" ? s.type.slice(0, 64) : null,
          startMs: num(s.startMs) ?? 0,
          endMs: num(s.endMs) ?? 0,
        }))
    : [];
  return {
    selectedTrackId:
      typeof body.selectedTrackId === "string"
        ? body.selectedTrackId.slice(0, 100)
        : null,
    selectedSectionLabel:
      typeof body.selectedSectionLabel === "string"
        ? body.selectedSectionLabel.slice(0, 120)
        : null,
    tracks,
    sections,
  };
}

/**
 * Build the chat context from server rows only. Every source degrades to
 * null/empty on failure so chat still answers (honestly, with less info)
 * instead of 500ing when e.g. a quota read hiccups.
 */
type ServerContext = { ctx: ApChatContext; listenTarget: ListenTarget | null; beatListenTarget: ListenTarget | null };

/**
 * Recordings for inventory. One unknown column makes PostgREST reject the
 * whole select, so try real-column candidates richest-first and log every
 * error instead of silently counting 0 takes (the 2026-12-31 bug: the old
 * select named placement_start_ms, which is metadata, not a column).
 * Supplements by task_id and by console-clip recording_id so takes whose
 * project_id drifted, or clip takes that lost is_selected, still count.
 */
async function fetchRecordings(
  service: Service,
  projectId: string,
  tasks: Row[]
): Promise<Row[]> {
  const byId = new Map<string, Row>();
  const merge = (rows: Row[] | null | undefined) => {
    for (const r of rows ?? []) {
      const id = str(r.id);
      if (id && !byId.has(id)) byId.set(id, r);
    }
  };
  const query = async (
    apply: (q: ReturnType<ReturnType<Service["from"]>["select"]>) => unknown
  ): Promise<Row[]> => {
    for (const cols of RECORDING_SELECT_CANDIDATES) {
      try {
        const { data, error } = (await apply(
          service.from("recordings").select(cols)
        )) as { data: Row[] | null; error: { message: string } | null };
        if (!error) return data ?? [];
        console.error("[ap-chat] recordings select", cols, error.message);
      } catch (e) {
        console.error("[ap-chat] recordings select", e instanceof Error ? e.message : e);
      }
    }
    return [];
  };

  merge(await query((q) => q.eq("project_id", projectId).limit(1000)));

  const taskIds = tasks.map((t) => str(t.id)).filter((v): v is string => Boolean(v));
  if (taskIds.length) {
    merge(
      await query((q) => q.in("task_id", taskIds.slice(0, 200)).limit(1000))
    );
  }
  const missingClipIds = clipReferencedRecordingIds(tasks).filter(
    (id) => !byId.has(id)
  );
  if (missingClipIds.length) {
    const rows = await query((q) =>
      q.in("id", missingClipIds.slice(0, 200)).limit(1000)
    );
    // Only accept clip rows that belong to this project's tasks.
    merge(rows.filter((r) => taskIds.includes(str(r.task_id) || "")));
  }
  return [...byId.values()];
}



async function buildServerContext(
  service: Service,
  loaded: LoadedProject,
  userId: string,
  hints: ClientHints
): Promise<ServerContext> {
  const { project, metadata } = loaded;
  const projectId = String(project.id);

  const [beatRes, sectionsRes, tasksRes, produce, wallet, beatQuota, masterRes, songRes, jobsRes] =
    await Promise.all([
      (async (): Promise<Row | null> => {
        try {
          const activeBeatId = str(metadata.active_beat_id);
          if (activeBeatId) {
            const { data } = await service
              .from("beats")
              .select("*")
              .eq("id", activeBeatId)
              .eq("project_id", projectId)
              .maybeSingle();
            if (data) return data as Row;
          }
          const { data } = await service
            .from("beats")
            .select("*")
            .eq("project_id", projectId)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          return (data as Row | null) ?? null;
        } catch {
          return null;
        }
      })(),
      (async (): Promise<Row[]> => {
        try {
          const { data } = await service
            .from("song_sections")
            .select("*")
            .eq("project_id", projectId)
            .order("order_index", { ascending: true });
          return (data as Row[] | null) ?? [];
        } catch {
          return [];
        }
      })(),
      (async (): Promise<Row[]> => {
        try {
          const { data } = await service
            .from("recording_tasks")
            .select("*")
            .eq("project_id", projectId)
            .order("start_ms", { ascending: true });
          return (data as Row[] | null) ?? [];
        } catch {
          return [];
        }
      })(),
      getProduceQuota(service, projectId, userId).catch(() => null),
      getCreditWallet(userId).catch(() => null),
      getBeatGenQuota(userId).catch(() => null),
      (async (): Promise<Row | null> => {
        try {
          const { data } = await service
            .from("audio_versions")
            .select("*")
            .eq("project_id", projectId)
            .eq("kind", "master")
            .order("version", { ascending: false })
            .limit(1)
            .maybeSingle();
          return (data as Row | null) ?? null;
        } catch { return null; }
      })(),
      (async (): Promise<Row | null> => {
        try {
          const { data } = await service
            .from("songs")
            .select("id, audio_path, status, version, metadata, created_at")
            .eq("project_id", projectId)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          return (data as Row | null) ?? null;
        } catch { return null; }
      })(),
      (async (): Promise<Row[]> => {
        try {
          const { data } = await service
            .from("jobs")
            .select("id, type, status, output_data, created_at, completed_at")
            .eq("project_id", projectId)
            .eq("type", "PRODUCE_SONG")
            .order("created_at", { ascending: false })
            .limit(10);
          return (data as Row[] | null) ?? [];
        } catch { return []; }
      })(),
    ]);

  const beat = beatRes;
  const hasBeat = Boolean(beat && str(beat.audio_path));

  const recordingsRes = await fetchRecordings(service, projectId, tasksRes);
  // Inventory counts every take with audio (any selection/status) plus
  // console-clip audio, incl. takes on inactive tasks — AP must never
  // tell the artist to re-record while takes exist in the project.
  const inventory = buildVocalInventory(tasksRes, recordingsRes);
  const selectedVocalPath = inventory.representativePath;

  const clientTrackLabels = new Map(hints.tracks.map((t) => [t.id, t.label]));
  const tracks: ApChatTrackRef[] = [];
  if (beat) {
    tracks.push({
      id: "beat",
      label: clientTrackLabels.get("beat") || "Beat",
      kind: "beat",
      role: null,
      hasAudio: hasBeat,
    });
  }
  const hasVocal = inventory.hasVocal;
  for (const task of tasksRes) {
    const id = str(task.id);
    if (!id) continue;
    const inv = inventory.byTask.get(id);
    const status = String(task.status || "").toLowerCase();
    const inactive =
      status === "skipped" || status === "cancelled" || task.active === false;
    // Inactive tracks with recorded audio stay visible: hiding them is
    // how AP ended up claiming 0 takes on a recorded song.
    if (inactive && !inv?.hasAudio) continue;
    const type = str(task.type);
    const hasAudio = inv?.hasAudio ?? false;
    tracks.push({
      id,
      label:
        clientTrackLabels.get(id) ||
        str(task.title) ||
        (type ? type.replace(/_/g, " ") : "Vocal track"),
      kind: "vocal",
      role: type,
      hasAudio,
      takeCount: inv?.takeCount ?? 0,
      selectedTakeCount: inv?.selectedTakeCount ?? 0,
      clipCount: inv?.clipCount ?? 0,
      clipStartMs: inv?.clipStartMs ?? num(task.start_ms),
      clipEndMs: inv?.clipEndMs ?? num(task.end_ms),
    });
  }

  const clientSectionLabels = new Map(
    hints.sections.filter((s) => s.label).map((s) => [s.id, s.label])
  );
  const sections: ApChatSectionRef[] = [];
  for (const s of sectionsRes) {
    const id = str(s.id);
    if (!id) continue;
    const type = str(s.type);
    sections.push({
      id,
      label: clientSectionLabels.get(id) || str(s.label) || type || "Section",
      type,
      startMs: num(s.start_ms) ?? 0,
      endMs: num(s.end_ms) ?? 0,
    });
  }

  const selectedTrackId =
    hints.selectedTrackId && tracks.some((t) => t.id === hints.selectedTrackId)
      ? hints.selectedTrackId
      : null;
  const wantedSection = hints.selectedSectionLabel?.toLowerCase();
  const matchedSection = wantedSection
    ? sections.find(
        (s) =>
          s.label.toLowerCase() === wantedSection ||
          (s.type || "").toLowerCase() === wantedSection
      )
    : undefined;

  // Produced master is a fact from real rows (audio_versions, songs,
  // completed produce job) — never inferred from quota alone, which
  // previously let AP deny a master that exists.
  const doneJob = jobsRes.find(
    (j) => (j.status === "complete" || j.status === "completed") && asRecord(j.output_data)
  );
  const jobOut = asRecord(doneJob?.output_data);
  const masterPath =
    (str(masterRes?.audio_path) && isStoragePath(str(masterRes?.audio_path)) ? str(masterRes?.audio_path) : null) ||
    (str(songRes?.audio_path) && isStoragePath(str(songRes?.audio_path)) ? str(songRes?.audio_path) : null) ||
    [jobOut.master_storage_path, jobOut.master_path, jobOut.mix_storage_path]
      .map((v) => str(v))
      .find((v) => v && isStoragePath(v)) ||
    null;
  const masterSource = masterRes?.audio_path
    ? "audio_versions"
    : songRes?.audio_path
      ? "songs"
      : masterPath
        ? "produce job"
        : null;
  const masterVersion = num(masterRes?.version) ?? num(songRes?.version);
  const masterCreatedAt = str(masterRes?.created_at) || str(songRes?.created_at) || str(doneJob?.completed_at) || str(doneJob?.created_at);
  const hasMaster = Boolean(masterPath) || Boolean(produce && produce.used > 0);
  // Measured analysis stored by produce/QC, wherever it landed.
  const analysis: string[] = [];
  const collectAnalysis = (obj: Row, prefix: string, depth: number) => {
    if (depth > 3 || analysis.length >= 12) return;
    for (const [k, v] of Object.entries(obj)) {
      if (analysis.length >= 12) return;
      if (/(path|url|key|id)$/i.test(k)) continue;
      if (typeof v === "number" && /loudness|lufs|peak|width|integrated|duration|rms|crest|dynamic/i.test(k)) {
        analysis.push(`${prefix}${k}=${Math.round(v * 100) / 100}`);
      } else if (typeof v === "string" && /qc|verdict|quality/i.test(k) && v.length <= 120) {
        analysis.push(`${prefix}${k}=${v}`);
      } else if (v && typeof v === "object" && !Array.isArray(v) && /analysis|qc|master|metrics|loudness/i.test(k)) {
        collectAnalysis(v as Row, `${k}.`, depth + 1);
      }
    }
  };
  collectAnalysis(asRecord(masterRes?.metadata), "", 0);
  collectAnalysis(asRecord(songRes?.metadata), "", 0);
  collectAnalysis(jobOut, "", 0);
  const masterDurationMs =
    num(asRecord(masterRes?.metadata).duration_ms) ?? num(jobOut.duration_ms) ?? num(jobOut.master_duration_ms);
  const beatListenTarget: ListenTarget | null =
    hasBeat && str(beat?.audio_path)
      ? { audioPath: str(beat?.audio_path) as string, label: "beat", durationMs: num(beat?.duration_ms) }
      : null;
  const listenTarget: ListenTarget | null = masterPath
    ? { audioPath: masterPath, label: `produced master${masterVersion ? ` v${masterVersion}` : ""}`, durationMs: masterDurationMs }
    : hasBeat && str(beat?.audio_path)
      ? { audioPath: str(beat?.audio_path) as string, label: "beat", durationMs: num(beat?.duration_ms) }
      : selectedVocalPath
        ? { audioPath: selectedVocalPath, label: "selected vocal take", durationMs: null }
        : null;
  const direction = asRecord(metadata.production_direction);
  const lyricsRaw = metadata.ap_chat_lyrics;
  const lyricsPresent =
    (typeof lyricsRaw === "string" && lyricsRaw.trim().length > 0) ||
    Boolean(str(asRecord(lyricsRaw).text));

  const ctx = buildChatContext({
    projectId,
    title: str(project.title) || "Untitled",
    genre: str(project.genre),
    mood: str(project.mood),
    tempo: num(beat?.bpm) ?? num(project.tempo),
    key: str(beat?.key),
    status: str(project.status),
    hasBeat,
    hasVocal,
    hasMaster,
    tracks,
    sections,
    selectedTrackId,
    selectedSectionLabel: matchedSection ? matchedSection.label : null,
    creditsBalance: wallet ? wallet.balance : null,
    produce: produce
      ? { used: produce.used, free: produce.free, nextCost: produce.nextCost }
      : null,
    beatQuota: beatQuota
      ? {
          freeRemaining: beatQuota.remaining,
          nextCost:
            beatQuota.isPaid || beatQuota.remaining > 0 ? 0 : BEAT_CREDIT_COST,
        }
      : null,
    downloadUnlocked:
      metadata.download_unlocked === true || metadata.session_paid === true,
    directionSummary: str(direction.plainSummary),
    lyricsPresent,
    lyrics:
      typeof lyricsRaw === "string"
        ? lyricsRaw
        : str(asRecord(lyricsRaw).text),
    vocalInventory: {
      totalTakes: inventory.totalTakes,
      selectedTakes: inventory.selectedTakes,
      totalClips: inventory.totalClips,
      resolvedClips: inventory.resolvedClips,
      clipReferencedTakes: inventory.clipReferencedTakes,
      tracksWithAudio: inventory.tracksWithAudio,
      orphanTakes: inventory.orphanTakes,
    },
    master: {
      exists: hasMaster,
      version: masterVersion,
      source: masterSource,
      createdAt: masterCreatedAt,
      durationMs: masterDurationMs,
    },
    analysis: [...new Set(analysis)],
  });
  return { ctx, listenTarget, beatListenTarget };
}

function contextSummary(ctx: ApChatContext, suggestions: string[]) {
  return {
    stage: ctx.stage,
    title: ctx.title,
    hasBeat: ctx.hasBeat,
    hasVocal: ctx.hasVocal,
    hasMaster: ctx.hasMaster,
    creditsBalance: ctx.creditsBalance,
    produce: ctx.produce,
    beatQuota: ctx.beatQuota,
    downloadUnlocked: ctx.downloadUnlocked,
    directionSummary: ctx.directionSummary,
    lyricsPresent: ctx.lyricsPresent,
    master: ctx.master,
    vocalInventory: ctx.vocalInventory,
    listening: ctx.listening
      ? { status: ctx.listening.status, target: ctx.listening.target }
      : null,
    suggestions,
  };
}

function safeSuggestions(ctx: ApChatContext): string[] {
  try {
    const s = suggestionsForContext(ctx);
    return Array.isArray(s) ? s.filter((x) => typeof x === "string").slice(0, 6) : [];
  } catch {
    return [];
  }
}

/** Last-resort plan so chat never 500s on a brain failure. */
function staticFallbackPlan(ctx: ApChatContext): ApChatPlan {
  return {
    outcome: "clarify",
    category: "general",
    reply:
      "I hit a snag thinking that through. Try telling me one thing at a time — like \"make the chorus bigger\" or \"produce it\" — and I'll take it from there.",
    actions: [],
    needsConfirmation: false,
    suggestions: safeSuggestions(ctx),
    source: "fallback",
    lastTarget: null,
  };
}

function resolveFallback(message: string, ctx: ApChatContext): ApChatPlan {
  try {
    return fallbackPlan(message, ctx) || staticFallbackPlan(ctx);
  } catch {
    return staticFallbackPlan(ctx);
  }
}

/**
 * Rules first; the model is called ONLY on the needsModel path (cost
 * guard), and any model failure degrades to the deterministic fallback.
 */
async function resolvePlan(
  message: string,
  ctx: ApChatContext,
  history: ApChatTurn[],
  lastTarget: string | null
): Promise<ApChatPlan> {
  let routed: ReturnType<typeof routeChatMessage>;
  try {
    routed = routeChatMessage(message, ctx, { lastTarget });
  } catch (e) {
    console.error("[ap-chat] router", e instanceof Error ? e.message : e);
    return resolveFallback(message, ctx);
  }
  if ("plan" in routed && routed.plan) return routed.plan;
  const modelRoute = "needsModel" in routed ? routed : null;
  if (!modelRoute) return resolveFallback(message, ctx);

  if (!isApModelConfigured()) return resolveFallback(message, ctx);
  try {
    const { text: raw } = await apChat(
      [
        { role: "system", content: buildChatSystemPrompt(ctx) },
        {
          role: "user",
          content: buildChatUserPrompt(message, history, ctx, lastTarget, modelRoute.hint),
        },
      ],
      { tier: "chat", temperature: 0.4, maxTokens: 1200, responseFormat: "json_object" }
    );
    return parseModelPlan(raw, ctx, { assessmentOnly: modelRoute.assessmentOnly }) || resolveFallback(message, ctx);
  } catch (e) {
    console.error("[ap-chat] model", e instanceof Error ? e.message : e);
    return resolveFallback(message, ctx);
  }
}

/**
 * Re-validate every plan's actions server-side (rules, model and fallback
 * alike) and recompute confirmation + cost from server context. Nothing
 * the router/model claims about money is trusted.
 */
function finalizePlan(plan: ApChatPlan, ctx: ApChatContext): ApChatPlan {
  let actions: ApChatAction[] = [];
  try {
    actions = validateChatActions(plan.actions ?? [], ctx) ?? [];
  } catch (e) {
    console.error("[ap-chat] validate", e instanceof Error ? e.message : e);
    actions = [];
  }
  const confirm = needsConfirmation(actions);
  const suggestions =
    Array.isArray(plan.suggestions) && plan.suggestions.length
      ? plan.suggestions.filter((s) => typeof s === "string").slice(0, 6)
      : safeSuggestions(ctx);
  return {
    ...plan,
    reply:
      typeof plan.reply === "string" && plan.reply.trim()
        ? sanitizeReplyAgainstContext(plan.reply.trim(), ctx)
        : "Done — tell me what you'd like next.",
    actions,
    needsConfirmation: confirm,
    cost: confirm ? quoteCost(actions, ctx) : undefined,
    suggestions,
    lastTarget:
      typeof plan.lastTarget === "string" ? plan.lastTarget.slice(0, 120) : null,
  };
}

const SAFE_KINDS = new Set(["direction", "rename_project", "save_lyrics"]);

/**
 * Execute safe server actions and persist the transcript in one write,
 * merged over a FRESH metadata read so concurrent entitlement writes
 * (download unlock, payment flags) are never clobbered. Returns the
 * labels actually executed plus the persisted turns; on write failure
 * executedLabels is empty so the reply never claims work that didn't land.
 */
async function persistTurn(
  service: Service,
  projectId: string,
  userId: string,
  plan: ApChatPlan,
  userTurn: ApChatTurn
): Promise<{ executedLabels: string[]; turns: ApChatTurn[]; lastTarget: string | null }> {
  const { data: fresh } = await service
    .from("projects")
    .select("metadata")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  const metadata: Row = { ...asRecord((fresh as Row | null)?.metadata) };
  const stored = readStoredChat(metadata);

  const executedLabels: string[] = [];
  const patch: Row = {};

  for (const action of plan.actions) {
    if (!SAFE_KINDS.has(action.kind)) continue;
    if (action.kind === "direction") {
      const existing = asRecord(metadata.production_direction);
      const merged = validateDirection(
        mergeProductionDirection(
          Object.keys(existing).length
            ? (existing as ProductionDirection)
            : null,
          action.direction
        )
      );
      metadata.production_direction = merged;
      executedLabels.push(action.label);
    } else if (action.kind === "rename_project") {
      const title = action.title.trim().slice(0, 120);
      if (title) {
        patch.title = title;
        executedLabels.push(action.label);
      }
    } else if (action.kind === "save_lyrics") {
      const lyrics = action.lyrics.trim().slice(0, MAX_LYRICS_CHARS);
      if (lyrics) {
        metadata.ap_chat_lyrics = lyrics;
        executedLabels.push(action.label);
      }
    }
  }

  const apTurn: ApChatTurn = {
    role: "ap",
    text: plan.reply,
    at: new Date().toISOString(),
    outcome: plan.outcome,
    actionLabels: plan.actions.map((a) => a.label).slice(0, 12),
  };
  const turns = [...stored.turns, userTurn, apTurn].slice(-MAX_TURNS);
  const lastTarget = plan.lastTarget ?? stored.lastTarget;
  metadata.ap_chat = {
    turns,
    lastTarget,
    updatedAt: new Date().toISOString(),
  };
  patch.metadata = metadata;

  const { error } = await service
    .from("projects")
    .update(patch)
    .eq("id", projectId)
    .eq("user_id", userId);
  if (error) {
    console.error("[ap-chat] persist", error.message);
    return { executedLabels: [], turns: stored.turns, lastTarget: stored.lastTarget };
  }
  return { executedLabels, turns, lastTarget };
}

function rateLimited(retryAfterSec: number) {
  return NextResponse.json(
    {
      error:
        "You're sending messages a bit fast — give it a few seconds and try again.",
      retryAfterSec,
    },
    { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
  );
}

/** GET /api/projects/:id/chat — transcript + context for UI hydration. */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const { id: projectId } = await ctx.params;
    const { user, error } = await requireUser();
    if (error || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const limit = checkRateLimit(`ap-chat-get:${user.id}:${projectId}`, 120, 60_000);
    if (!limit.ok) return rateLimited(limit.retryAfterSec);

    const service = createServiceClient();
    const loaded = await loadOwnedProject(service, projectId, user.id);
    if (!loaded) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const { ctx: chatCtx } = await buildServerContext(service, loaded, user.id, EMPTY_HINTS);
    const suggestions = safeSuggestions(chatCtx);
    return NextResponse.json({
      ok: true,
      turns: loaded.stored.turns,
      lastTarget: loaded.stored.lastTarget,
      suggestions,
      context: contextSummary(chatCtx, suggestions),
    });
  } catch (e) {
    console.error("[ap-chat] GET", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: "Couldn't load your chat just now — try again in a moment." },
      { status: 500 }
    );
  }
}

/** POST /api/projects/:id/chat — one producer-session turn. */
export async function POST(req: Request, ctx: Ctx) {
  try {
    const { id: projectId } = await ctx.params;
    const { user, error } = await requireUser();
    if (error || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: Partial<ApChatRequest> = {};
    try {
      body = (await req.json()) as Partial<ApChatRequest>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
      return NextResponse.json(
        { error: "Tell me what you'd like to do with this song." },
        { status: 400 }
      );
    }
    if (message.length > MAX_MESSAGE_CHARS) {
      return NextResponse.json(
        {
          error: `That's a lot at once — keep it under ${MAX_MESSAGE_CHARS} characters (paste lyrics a section or two at a time).`,
        },
        { status: 400 }
      );
    }

    const service = createServiceClient();
    const loaded = await loadOwnedProject(service, projectId, user.id);
    if (!loaded) return NextResponse.json({ error: "Not found" }, { status: 404 });

    // Per user+project burst limit, plus a per-user daily-ish ceiling so
    // the model path can't be farmed across projects. Best-effort
    // in-memory limiter (per instance), same as the auth endpoints.
    const burst = checkRateLimit(`ap-chat:${user.id}:${projectId}`, 30, 60_000);
    if (!burst.ok) return rateLimited(burst.retryAfterSec);
    const daily = checkRateLimit(`ap-chat-day:${user.id}`, 300, 24 * 60 * 60_000);
    if (!daily.ok) return rateLimited(daily.retryAfterSec);

    const { ctx: chatCtx, listenTarget, beatListenTarget } = await buildServerContext(
      service,
      loaded,
      user.id,
      sanitizeHints(body)
    );
    // A producer hears: on sound-judgement questions, listen to the
    // real audio (cached per master version) before answering.
    if (needsListening(message)) {
      // Beat opinion -> listen to the beat itself (groove/drums/chords
      // unmasked by the vocal); other sound questions -> master first.
      const aboutBeat = /@beat\b|\b(beat|instrumental|groove|drums|bass|chords)\b/i.test(message);
      const target = aboutBeat && beatListenTarget ? beatListenTarget : listenTarget;
      const cache = asRecord(loaded.metadata.ap_chat_listening);
      const key = target
        ? listeningCacheKey({
            audioPath: target.audioPath,
            version: target.label === "beat" ? null : chatCtx.master.version,
            createdAt: target.label === "beat" ? null : chatCtx.master.createdAt,
            model: audioModel(),
          })
        : null;
      // Cache is a small keyed map (beat + master listens coexist);
      // the old single-entry shape is still read.
      const cacheEntries = asRecord(cache.entries);
      const cachedEntry = key
        ? asRecord(cacheEntries[key] ?? (cache.key === key ? cache : null))
        : {};
      if (key && str(cachedEntry.summary)) {
        chatCtx.listening = {
          status: "cached",
          summary: str(cachedEntry.summary),
          model: str(cachedEntry.model),
          target: str(cachedEntry.target),
          heardAt: str(cachedEntry.heardAt),
        };
      } else {
        chatCtx.listening = await listenToAudio({
          target,
          sections: chatCtx.sections,
          title: chatCtx.title,
          genre: chatCtx.genre,
          question: message,
        });
        if (key && chatCtx.listening.status === "heard" && chatCtx.listening.summary) {
          const { data: fresh } = await service
            .from("projects")
            .select("metadata")
            .eq("id", projectId)
            .eq("user_id", user.id)
            .maybeSingle();
          const metadata: Row = { ...asRecord((fresh as Row | null)?.metadata) };
          const prevCache = asRecord(metadata.ap_chat_listening);
          const entries: Row = { ...asRecord(prevCache.entries) };
          if (typeof prevCache.key === "string" && str(prevCache.summary)) {
            entries[prevCache.key] = {
              summary: prevCache.summary,
              model: prevCache.model,
              target: prevCache.target,
              heardAt: prevCache.heardAt,
            };
          }
          entries[key] = {
            summary: chatCtx.listening.summary,
            model: chatCtx.listening.model,
            target: chatCtx.listening.target,
            heardAt: chatCtx.listening.heardAt,
          };
          // Keep the map bounded (beat + master + a couple of versions).
          const bounded = Object.fromEntries(Object.entries(entries).slice(-4));
          metadata.ap_chat_listening = { entries: bounded };
          await service.from("projects").update({ metadata }).eq("id", projectId).eq("user_id", user.id);
        }
      }
    }
    const lastTarget =
      loaded.stored.lastTarget ??
      (typeof body.lastTarget === "string" ? body.lastTarget.slice(0, 120) : null);
    const history = loaded.stored.turns.slice(-HISTORY_TURNS_FOR_MODEL);

    const plan = finalizePlan(
      await resolvePlan(message, chatCtx, history, lastTarget),
      chatCtx
    );

    const userTurn: ApChatTurn = {
      role: "user",
      text: message,
      at: new Date().toISOString(),
    };
    const persisted = await persistTurn(service, projectId, user.id, plan, userTurn);

    // Reflect safe actions that landed in the returned context summary.
    const summaryCtx: ApChatContext = { ...chatCtx };
    for (const action of plan.actions) {
      if (!persisted.executedLabels.includes(action.label)) continue;
      if (action.kind === "rename_project") {
        summaryCtx.title = action.title.trim().slice(0, 120) || summaryCtx.title;
      } else if (action.kind === "save_lyrics") {
        summaryCtx.lyricsPresent = true;
      } else if (action.kind === "direction") {
        summaryCtx.directionSummary =
          str(action.direction.plainSummary) ?? summaryCtx.directionSummary;
      }
    }

    return NextResponse.json({
      ok: true,
      plan,
      executedLabels: persisted.executedLabels,
      turns: persisted.turns,
      lastTarget: persisted.lastTarget,
      context: contextSummary(summaryCtx, plan.suggestions),
    });
  } catch (e) {
    console.error("[ap-chat] POST", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: "Something went wrong on my side — try that again in a moment." },
      { status: 500 }
    );
  }
}
