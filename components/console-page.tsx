"use client";

/**
 * Studio (control) page — /app/console/[id]
 * Same project as Booth (/app/studio/[id]): recording_tasks, takes, FX, clips.
 * Includes a "Vocals guidance" sheet that opens the same Gemini/Lyria-driven
 * vocal coaching (lead, double, harmony, adlib, background) generated via the
 * model or fallen back to the static PART_COACH copy.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ConsoleAppBar } from "@/components/console-app-bar";
import {
  ProducerView,
  DEFAULT_TRACK_FX,
  type ProducerLayer,
  type ProducerSection,
  type TrackFx,
} from "@/components/producer-view";
import { isConsoleOwned, normalizeEditMode } from "@/lib/edit-ownership";
import { ConsoleHandoffSheet } from "@/components/booth/console-handoff-sheet";
import { ProduceQuotaGuard } from "@/components/produce-quota-guard";
import {
  LongTakePrompt,
  RelabelTakePicker,
  RelabelToast,
  RelabelTracksSheet,
  relabelConfirmation,
  relabelRoleName,
  relabelTake,
  type RelabelChoice,
  type RelabelTrackRow,
} from "@/components/console/relabel-take";
import { VocalsGuidanceSheet } from "@/components/vocals-guidance-sheet";
/** Pre-decode the beat AudioBuffer when the Console page loads, so it's ready for immediate playback and avoids the "scratch" glitch on desktop. */
const preDecodeBeat = (beatUrl: string | null) => {
  if (!beatUrl) return;
  const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
  fetch(beatUrl)
    .then((r) => r.arrayBuffer())
    .then((buf) => ctx.decodeAudioData(buf))
    .then((ab) => {
      // Store in a global so ProducerView can pick it up
      ;(window as any)._ap_beatBuffer = ab;
    })
    .catch(() => {/* ignore */});
};

/** Per-track facts used by "What is this take?", the long-take prompt and the trim warning. */
type TakeInfo = {
  taskId: string;
  label: string;
  type: string;
  sectionLabel: string | null;
  vocalScope: string | null;
  /** Planned part window (task end_ms - start_ms), when known */
  windowMs: number | null;
  /** Selected take length from session-preview, when known */
  takeDurationMs: number | null;
  recordingId: string | null;
  /** Total length of Console clips on this track, when clips exist */
  clipsTotalMs: number | null;
};

function isTakeTrimmed(info: TakeInfo): boolean {
  if (info.clipsTotalMs == null || info.takeDurationMs == null) return false;
  return info.clipsTotalMs < info.takeDurationMs - 2000;
}

type TaskRow = {
  id: string;
  type?: string | null;
  title?: string | null;
  instruction?: string | null;
  status?: string | null;
  selected_in_plan?: boolean | null;
  active?: boolean | null;
  plan_source?: string | null;
  start_ms?: number | null;
  end_ms?: number | null;
  /** Canonical Producer View FX (column). Prefer over metadata.track_fx. */
  track_fx?: Record<string, number> | null;
  /** Canonical track chrome color (column). Prefer over metadata.track_color. */
  track_color?: string | null;
  metadata?: {
    track_fx?: Record<string, number>;
    track_color?: string;
    section_label?: string;
    plan_source?: string;
    /** "full_song" | "section" — what this take covers (relabel) */
    vocal_scope?: string;
    role_user_set?: boolean;
    /** DAW split regions on this track (same lane, multiple clips) */
    console_clips?: Array<{
      id?: string;
      start_ms?: number;
      end_ms?: number;
      recording_id?: string | null;
    }>;
  } | null;
  song_sections?: { label?: string | null; type?: string | null } | null;
};

/**
 * True while any Console modal (mixer, take picker, FX editor, handoff, …) is on screen.
 * Every modal in this app renders with role="dialog" + aria-modal="true", so a DOM scan
 * is enough — the floating "Takes" tab must never sit on top of one.
 */
function useModalOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let raf = 0;
    const read = () => {
      raf = 0;
      let found = false;
      const nodes = document.querySelectorAll('[role="dialog"], [aria-modal="true"]');
      for (const node of Array.from(nodes)) {
        const el = node as HTMLElement;
        if (el.closest("template")) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        // Must actually be on screen: a dialog parked off-viewport is not open.
        if (r.bottom <= 0 || r.right <= 0) continue;
        if (r.top >= window.innerHeight || r.left >= window.innerWidth) continue;
        found = true;
        break;
      }
      setOpen((prev) => (prev === found ? prev : found));
    };
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(read);
    };
    read();
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden", "aria-hidden"],
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, []);
  return open;
}

export default function ConsolePage({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("Session");
  const [tempo, setTempo] = useState<number | null>(null);
  const [genre, setGenre] = useState<string | null>(null);
  const [beatUrl, setBeatUrl] = useState<string | null>(null);
  const [beatDurationMs, setBeatDurationMs] = useState<number | null>(null);
  const [layers, setLayers] = useState<ProducerLayer[]>([]);
  const [sections, setSections] = useState<ProducerSection[]>([]);
  const [hasMaster, setHasMaster] = useState(false);
  /** Song still owned by Booth: ask before the one-way hand-off. */
  const [needsHandoff, setNeedsHandoff] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  /** "What is this take?" state */
  const [takeInfos, setTakeInfos] = useState<TakeInfo[]>([]);
  const takeInfosRef = useRef<TakeInfo[]>([]);
  const prevRecordingByTaskRef = useRef<Map<string, string | null> | null>(null);
  const dismissedLongTakeRef = useRef<Set<string>>(new Set());
  const produceConfirmedAtRef = useRef<number>(0);
  const [takesSheetOpen, setTakesSheetOpen] = useState(false);
  /** A Console modal is open: the floating Takes tab must not float over it. */
  const modalOpen = useModalOpen();
  const [relabelTaskId, setRelabelTaskId] = useState<string | null>(null);
  const [relabelBusy, setRelabelBusy] = useState(false);
  const [relabelError, setRelabelError] = useState<string | null>(null);
  const [relabelToast, setRelabelToast] = useState<string | null>(null);
  const [longTake, setLongTake] = useState<{ taskId: string; recordingId: string; sectionLabel: string } | null>(null);
  const [vocalsGuidanceOpen, setVocalsGuidanceOpen] = useState(false);

  const load = useCallback(async (opts?: { soft?: boolean }) => {
    // soft=true refreshes data without unmounting Console (avoids full-page flash on small edits)
    if (!opts?.soft) setLoading(true);
    setError(null);
    try {
      if (!opts?.soft) {
        const gate = await fetch(`/api/projects/${projectId}`);
        if (gate.ok) {
          const gj = await gate.json();
          const gp = gj.project || gj;
          if (normalizeEditMode(gp?.edit_mode) !== "console") {
            setTitle(gp?.title || "Session");
            setNeedsHandoff(true);
            setLoading(false);
            return;
          }
        }
        setNeedsHandoff(false);
      }
      const [pr, br, tr, prev] = await Promise.all([
        fetch(`/api/projects/${projectId}`),
        fetch(`/api/projects/${projectId}/beat`),
        fetch(`/api/projects/${projectId}/recording-tasks?all=1`),
        fetch(`/api/projects/${projectId}/session-preview`),
      ]);
      const audioByTask = new Map<string, string>();
      const recordingIdByTask = new Map<string, string>();
      /** Canonical timeline placement from session-preview (includes recordingOffset). */
      const placementByTask = new Map<
        string,
        { startMs: number; endMs: number | null; durationMs: number | null }
      >();
      if (prev.ok) {
        try {
          const pj = await prev.json();
          const layersIn = (pj.layers || pj.recordings || []) as {
            task_id?: string;
            recording_id?: string;
            audio_url?: string;
            start_ms?: number;
            end_ms?: number | null;
            duration_ms?: number | null;
          }[];
          for (const row of layersIn) {
            if (row.task_id && row.audio_url) audioByTask.set(row.task_id, row.audio_url);
            if (row.task_id && row.recording_id) recordingIdByTask.set(row.task_id, row.recording_id);
            if (row.task_id && typeof row.start_ms === "number") {
              placementByTask.set(row.task_id, {
                startMs: row.start_ms,
                endMs: typeof row.end_ms === "number" ? row.end_ms : null,
                durationMs: typeof row.duration_ms === "number" ? row.duration_ms : null,
              });
            }
          }
          // beat may already be set from /beat; only fill gaps
          if (pj.beat_url || pj.beatUrl) {
            setBeatUrl((prev) => prev || pj.beat_url || pj.beatUrl);
          }
          if (typeof pj.beat_duration_ms === "number") {
            setBeatDurationMs((prev) => prev ?? pj.beat_duration_ms);
          }
        } catch {
          /* ignore */
        }
      }
      if (pr.ok) {
        const j = await pr.json();
        const p = j.project || j;
        setTitle(p?.title || "Session");
        setTempo(typeof p?.tempo === "number" ? p.tempo : null);
        // Same genre normalization Produce uses (tick.ts) so Console export
        // masters to the same genre loudness target as the produced song.
        setGenre(
          typeof p?.genre === "string"
            ? p.genre
            : Array.isArray(p?.genre)
              ? p.genre.filter((x: unknown) => typeof x === "string").join(" ") || null
              : p?.genre && typeof p.genre === "object" && typeof p.genre.name === "string"
                ? p.genre.name
                : null
        );
        const st = String(p?.status || "").toLowerCase();
        setHasMaster(
          st === "complete" ||
            st === "mastering" ||
            st === "mixing" ||
            Boolean(p?.master_url) ||
            Boolean(p?.has_master)
        );
      }
      if (br.ok) {
        const bj = await br.json();
        setBeatUrl(bj.audio_url || bj.url || null);
        if (typeof bj.duration_ms === "number") setBeatDurationMs(bj.duration_ms);
        else if (typeof bj.duration_sec === "number") setBeatDurationMs(Math.round(bj.duration_sec * 1000));
        else if (typeof bj.duration === "number") setBeatDurationMs(bj.duration > 1000 ? bj.duration : Math.round(bj.duration * 1000));
        // Pre-decode the beat buffer so it's ready for smooth playback on desktop
        preDecodeBeat(bj.audio_url || bj.url || null);
      }
      if (tr.ok) {
        const tj = await tr.json();
        const tasks = (tj.tasks || []) as TaskRow[];
        const infos: TakeInfo[] = [];
        const nextLayers: ProducerLayer[] = tasks
          .filter((tk) => {
            // Console only shows and edits Console-owned parts.
            if (!isConsoleOwned(tk.plan_source || tk.metadata?.plan_source)) return false;
            const st = (tk.status || "").toLowerCase();
            if (st === "skipped" || st === "cancelled") return false;
            if (tk.selected_in_plan === false) return false;
            if (tk.active === false && st !== "completed") return false;
            return tk.start_ms != null || st === "completed" || st === "pending";
          })
          .map((tk) => {
            const startMs = Number(tk.start_ms) || 0;
            const endMs = Number(tk.end_ms) || startMs + 8000;
            const meta = tk.metadata || {};
            // Prefer first-class columns; fall back to legacy metadata
            const tfRaw =
              tk.track_fx && typeof tk.track_fx === "object" && !Array.isArray(tk.track_fx)
                ? tk.track_fx
                : meta.track_fx && typeof meta.track_fx === "object"
                  ? meta.track_fx
                  : null;
            const colorRaw =
              typeof tk.track_color === "string" && tk.track_color
                ? tk.track_color
                : typeof meta.track_color === "string"
                  ? meta.track_color
                  : undefined;
            // AI plan stores section_label (Verse / Chorus). Uploaded tracks use task.title.
            const titleLabel =
              typeof tk.title === "string" && tk.title.trim()
                ? tk.title.trim()
                : undefined;
            const sectionLabel =
              (typeof meta.section_label === "string" && meta.section_label.trim()
                ? meta.section_label.trim()
                : undefined) ||
              tk.song_sections?.label ||
              titleLabel ||
              (typeof tk.type === "string" ? tk.type.replace(/_/g, " ") : undefined);
            const place = placementByTask.get(tk.id);
            // Prefer session-preview placement (placementStartMs) over bare plan section times
            const resolvedStart = place?.startMs ?? startMs;
            let resolvedEnd = endMs;
            if (place?.endMs != null) resolvedEnd = place.endMs;
            else if (place?.durationMs != null)
              resolvedEnd = resolvedStart + place.durationMs;
            const rawClips = Array.isArray(meta.console_clips)
              ? (meta.console_clips as Array<Record<string, unknown>>)
              : null;
            const clips =
              rawClips && rawClips.length > 0
                ? rawClips
                    .map((c) => {
                      const rid =
                        typeof c.recording_id === "string" && c.recording_id
                          ? c.recording_id
                          : typeof c.id === "string" && c.id.length > 8
                            ? c.id
                            : null;
                      // Stable same-origin URL so waveforms survive Console remounts
                      const proxy = rid ? `/api/recordings/${rid}/audio` : null;
                      return {
                        id: String(c.id || c.recording_id || ""),
                        startMs: Number(c.start_ms) || resolvedStart,
                        endMs: Number(c.end_ms) || resolvedEnd,
                        recordingId: rid,
                        audioUrl: proxy,
                        offsetMs: Math.max(0, Number((c as { offset_ms?: number }).offset_ms) || 0),
                      };
                    })
                    .filter((c) => c.id)
                : undefined;
            // Prefer task audio; fall back to first clip proxy so uploaded tracks still draw
            const taskAudio =
              audioByTask.get(tk.id) ||
              (clips && clips[0]?.audioUrl) ||
              null;
            infos.push({
              taskId: tk.id,
              label: ((typeof tk.title === "string" && tk.title.trim()) || tk.type || "lead").replace(/_/g, " "),
              type: String(tk.type || "lead").toLowerCase(),
              sectionLabel:
                (typeof meta.section_label === "string" && meta.section_label.trim()
                  ? meta.section_label.trim()
                  : null) ||
                (String(tk.song_sections?.label || "").trim() || null),
              vocalScope: typeof meta.vocal_scope === "string" ? meta.vocal_scope : null,
              windowMs:
                typeof tk.start_ms === "number" && typeof tk.end_ms === "number" && tk.end_ms > tk.start_ms
                  ? tk.end_ms - tk.start_ms
                  : null,
              takeDurationMs:
                place?.durationMs != null && place.durationMs > 0 ? place.durationMs : null,
              recordingId: recordingIdByTask.get(tk.id) || clips?.[0]?.recordingId || null,
              clipsTotalMs:
                clips && clips.length > 0
                  ? clips.reduce((sum, c) => sum + Math.max(0, c.endMs - c.startMs), 0)
                  : null,
            });
            return {
              id: tk.id,
              label: ((typeof tk.title === "string" && tk.title.trim()) || tk.type || "lead").replace(/_/g, " "),
              role: tk.type || "lead",
              sectionLabel,
              startMs: clips ? Math.min(...clips.map((c) => c.startMs)) : resolvedStart,
              endMs: clips ? Math.max(...clips.map((c) => c.endMs)) : resolvedEnd,
              audioUrl: taskAudio,
              recordingId: recordingIdByTask.get(tk.id) || clips?.[0]?.recordingId || null,
              clips,
              color: colorRaw,
              mediaOffsetMs: Math.max(
                0,
                Number((meta as { media_offset_ms?: number }).media_offset_ms) || 0
              ),
              lyric: tk.instruction || null,
              trackFx: tfRaw
                ? ({
                    ...DEFAULT_TRACK_FX,
                    // Preserve every TrackFx field from DB (gate/denoise/cleanup were previously dropped)
                    ...Object.fromEntries(
                      (Object.keys(DEFAULT_TRACK_FX) as (keyof typeof DEFAULT_TRACK_FX)[]).map(
                        (k) => {
                          const raw = (tfRaw as Record<string, unknown>)[k as string];
                          if (raw == null || raw === "") {
                            return [k, DEFAULT_TRACK_FX[k]];
                          }
                          const n = Number(raw);
                          return [k, Number.isFinite(n) ? n : DEFAULT_TRACK_FX[k]];
                        }
                      )
                    ),
                  } satisfies TrackFx)
                : null,
            };
          });
        setLayers(nextLayers);
        setTakeInfos(infos);
        takeInfosRef.current = infos;
        // Long-take prompt: a NEW take (recording changed since the last load) that is
        // much longer than its planned part, on a track not already marked full song.
        {
          const prevMap = prevRecordingByTaskRef.current;
          const nextMap = new Map<string, string | null>();
          let candidate: { taskId: string; recordingId: string; sectionLabel: string } | null = null;
          for (const info of infos) {
            nextMap.set(info.taskId, info.recordingId);
            if (!prevMap || candidate) continue;
            if (!info.recordingId) continue;
            if (prevMap.get(info.taskId) === info.recordingId) continue;
            if (info.vocalScope === "full_song") continue;
            if (dismissedLongTakeRef.current.has(info.recordingId)) continue;
            if (info.windowMs == null || info.takeDurationMs == null) continue;
            if (info.takeDurationMs > info.windowMs * 1.5) {
              candidate = {
                taskId: info.taskId,
                recordingId: info.recordingId,
                sectionLabel: info.sectionLabel || "this part",
              };
            }
          }
          prevRecordingByTaskRef.current = nextMap;
          if (candidate) setLongTake(candidate);
        }
        const byKey = new Map<string, ProducerSection>();
        for (const l of nextLayers) {
          const banner =
            (l.sectionLabel && String(l.sectionLabel).trim()) ||
            (l.label && String(l.label).trim()) ||
            "Section";
          const key = `${banner}:${l.startMs}`;
          if (!byKey.has(key)) {
            byKey.set(key, {
              id: key,
              label: banner,
              startMs: l.startMs,
              endMs: l.endMs,
            });
          } else {
            const s = byKey.get(key)!;
            s.endMs = Math.max(s.endMs, l.endMs);
          }
        }
        const derived = Array.from(byKey.values()).sort((a, b) => a.startMs - b.startMs);
        setSections(derived);
        // Don't block Console chrome on blueprint — sections already derived from tracks
        void (async () => {
          try {
            const secRes = await fetch(`/api/projects/${projectId}/blueprint`);
            if (!secRes.ok) return;
            const sj = await secRes.json();
            const raw = sj.sections || sj.song_sections || sj.blueprint?.sections || [];
            if (Array.isArray(raw) && raw.length) {
              setSections(
                raw.map(
                  (
                    s: { id?: string; label?: string; name?: string; start_ms?: number; end_ms?: number },
                    i: number
                  ) => ({
                    id: String(s.id || `sec-${i}`),
                    label: s.label || s.name || `Section ${i + 1}`,
                    startMs: Number(s.start_ms) || 0,
                    endMs: Number(s.end_ms) || (Number(s.start_ms) || 0) + 8000,
                  })
                )
              );
            }
          } catch {
            /* keep derived from tasks */
          }
        })();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load Console");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load({ soft: false });
  }, [load]);

  // Produce clip-cut warning: if a track's Console clips cover noticeably less than its
  // take, confirm before Produce runs. Capture-phase listener so ProducerView stays untouched.
  useEffect(() => {
    function onClickCapture(e: MouseEvent) {
      const target = e.target as Element | null;
      const btn = target && typeof target.closest === "function" ? target.closest("button") : null;
      if (!btn || btn.disabled) return;
      const text = (btn.textContent || "").trim();
      if (text.length > 40 || !/^produce\b/i.test(text)) return;
      if (Date.now() - produceConfirmedAtRef.current < 60000) return;
      if (!takeInfosRef.current.some(isTakeTrimmed)) return;
      const ok = window.confirm(
        "Some takes are trimmed in the Console - only the trimmed part will be produced. Continue?"
      );
      if (ok) {
        produceConfirmedAtRef.current = Date.now();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }
    document.addEventListener("click", onClickCapture, true);
    return () => document.removeEventListener("click", onClickCapture, true);
  }, []);

  const applyRelabel = useCallback(
    async (taskId: string, choice: RelabelChoice): Promise<boolean> => {
      setRelabelBusy(true);
      setRelabelError(null);
      try {
        const r = await relabelTake(taskId, choice);
        if (!r.ok) {
          setRelabelError(r.error);
          return false;
        }
        const roleName = relabelRoleName(choice.type);
        const fallbackTitle =
          choice.vocalScope === "full_song"
            ? `Full song - ${roleName}`
            : `${choice.sectionLabel || ""} ${roleName}`.trim();
        const nextTitle = r.title || fallbackTitle;
        setLayers((prev) =>
          prev.map((l) =>
            l.id === taskId
              ? {
                  ...l,
                  label: nextTitle,
                  role: choice.type,
                  sectionLabel:
                    choice.vocalScope === "full_song" ? "Full song" : choice.sectionLabel || l.sectionLabel,
                }
              : l
          )
        );
        const nextInfos = takeInfosRef.current.map((i) =>
          i.taskId === taskId
            ? {
                ...i,
                label: nextTitle,
                type: choice.type,
                vocalScope: choice.vocalScope,
                sectionLabel: choice.vocalScope === "full_song" ? null : choice.sectionLabel,
              }
            : i
        );
        takeInfosRef.current = nextInfos;
        setTakeInfos(nextInfos);
        setRelabelToast(relabelConfirmation(choice));
        void load({ soft: true });
        return true;
      } finally {
        setRelabelBusy(false);
      }
    },
    [load]
  );

  const clearRelabelToast = useCallback(() => setRelabelToast(null), []);

  const relabelRows: RelabelTrackRow[] = useMemo(
    () =>
      takeInfos.map((i) => ({
        id: i.taskId,
        label: i.label,
        description:
          i.vocalScope === "full_song"
            ? `Full song - ${relabelRoleName(i.type)}`
            : `${i.sectionLabel ? `${i.sectionLabel} - ` : ""}${relabelRoleName(i.type)}`,
      })),
    [takeInfos]
  );
  const sectionNames = useMemo(() => sections.map((s) => String(s.label || "")), [sections]);
  const relabelTarget = relabelTaskId ? takeInfos.find((i) => i.taskId === relabelTaskId) || null : null;

  async function confirmHandoff() {
    setHandingOff(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/handoff-console`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setError(j.error || "Could not open this song in Console");
        setNeedsHandoff(false);
        return;
      }
      setNeedsHandoff(false);
      await load({ soft: false });
    } finally {
      setHandingOff(false);
    }
  }

  const appBar = <ConsoleAppBar />;

  if (needsHandoff) {
    return (
      <>
      {appBar}
      <ConsoleHandoffSheet
        open
        songTitle={title}
        busy={handingOff}
        onConfirm={() => void confirmHandoff()}
        onCancel={() => router.push(`/app/studio/${projectId}`)}
      />
      </>
    );
  }

  if (loading) {
    return (
      <>
      {appBar}
      <div style={{ minHeight: "calc(100dvh - 52px - env(safe-area-inset-top, 0px))", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", placeItems: "center", padding: 24, boxSizing: "border-box", overflowX: "hidden", background: "#0B0A0F", color: "#9B96A3", fontFamily: "system-ui, sans-serif", textAlign: "center" }}>
        <div style={{ minWidth: 0, maxWidth: 360, width: "100%" }}>Opening Console…</div>
      </div>
      </>
    );
  }
  if (error) {
    return (
      <>
      {appBar}
      <div style={{ minHeight: "calc(100dvh - 52px - env(safe-area-inset-top, 0px))", display: "grid", placeItems: "center", background: "#0B0A0F", color: "#F4F1EC", fontFamily: "system-ui, sans-serif", padding: 24, textAlign: "center" }}>
        <div>
          <p style={{ color: "#F07167", overflowWrap: "anywhere" }}>{error}</p>
          <button type="button" onClick={() => router.push(`/app/studio/${projectId}`)} style={{ marginTop: 16, padding: "10px 16px", borderRadius: 999, border: "none", background: "#C17A12", color: "#0B0A0F", fontWeight: 700, cursor: "pointer" }}>
            Back to Booth
          </button>
        </div>
      </div>
      </>
    );
  }

  return (
    <>
    <ProducerView
      appBar={<ConsoleAppBar />}
      projectId={projectId}
      projectTitle={title}
      beatUrl={beatUrl}
      beatDurationMs={beatDurationMs}
      sections={sections}
      layers={layers}
      tempoBpm={tempo}
      projectGenre={genre}
      boothHref={`/app/studio/${projectId}`}
      libraryHref="/app"
      onClose={() => router.push(`/app/studio/${projectId}`)}
      onLayersChanged={() => void load({ soft: true })}
      onOpenTweak={() => void load({ soft: true })}
      tweaksEnabled={Boolean(beatUrl) || layers.some((l) => Boolean(l.audioUrl))}
      tweaksGateMessage={
        "Add a beat or record a take to start directing AP"
      }
    />
    {!modalOpen ? (
    <>
    <button
      type="button"
      onClick={() => setVocalsGuidanceOpen(true)}
      aria-label="Vocals guidance"
      title="Vocals guidance — how to record each vocal part"
      style={{
        position: "fixed",
        left: 0,
        top: "calc(50% + 92px)",
        transform: "translateY(-50%)",
        zIndex: 2147482700,
        padding: "10px 8px",
        minHeight: 44,
        border: "1px solid rgba(255,255,255,0.12)",
        borderLeft: "none",
        borderRadius: "0 10px 10px 0",
        background: "rgba(22,20,28,0.92)",
        color: "#E7A961",
        fontSize: 11,
        fontWeight: 700,
        fontFamily: "system-ui, sans-serif",
        cursor: "pointer",
        writingMode: "vertical-rl",
      }}
    >
      Vocals
    </button>
    <button
      type="button"
      onClick={() => setTakesSheetOpen(true)}
      aria-label="What is this take?"
      title="What is this take?"
      style={{
        position: "fixed",
        left: 0,
        top: "50%",
        transform: "translateY(-50%)",
        zIndex: 2147482700,
        padding: "10px 8px",
        minHeight: 44,
        border: "1px solid rgba(255,255,255,0.12)",
        borderLeft: "none",
        borderRadius: "0 10px 10px 0",
        background: "rgba(22,20,28,0.92)",
        color: "#F4F1EC",
        fontSize: 11,
        fontWeight: 700,
        fontFamily: "system-ui, sans-serif",
        cursor: "pointer",
        writingMode: "vertical-rl",
      }}
    >
      Takes
    </button>
    </>
    ) : null}
    <RelabelTracksSheet
      open={takesSheetOpen}
      tracks={relabelRows}
      onPick={(id) => {
        setTakesSheetOpen(false);
        setRelabelError(null);
        setRelabelTaskId(id);
      }}
      onClose={() => setTakesSheetOpen(false)}
    />
    <RelabelTakePicker
      open={Boolean(relabelTarget)}
      trackLabel={relabelTarget?.label || ""}
      currentType={relabelTarget?.type ?? null}
      currentSection={relabelTarget?.sectionLabel ?? null}
      currentScope={relabelTarget?.vocalScope ?? null}
      sections={sectionNames}
      busy={relabelBusy}
      error={relabelError}
      onSave={(choice) => {
        const id = relabelTaskId;
        if (!id) return;
        void applyRelabel(id, choice).then((ok) => {
          if (ok) setRelabelTaskId(null);
        });
      }}
      onClose={() => {
        if (relabelBusy) return;
        setRelabelTaskId(null);
        setRelabelError(null);
      }}
    />
    <LongTakePrompt
      open={Boolean(longTake) && !relabelTarget}
      sectionLabel={longTake?.sectionLabel || "this part"}
      busy={relabelBusy}
      onYes={() => {
        const lt = longTake;
        if (!lt) return;
        dismissedLongTakeRef.current.add(lt.recordingId);
        void applyRelabel(lt.taskId, { type: "lead", vocalScope: "full_song", sectionLabel: null }).then((ok) => {
          setLongTake(null);
          if (!ok) setRelabelToast("Could not save. Use Takes > What is this take? to try again.");
        });
      }}
      onNo={() => {
        if (longTake) dismissedLongTakeRef.current.add(longTake.recordingId);
        setLongTake(null);
      }}
    />
    <RelabelToast message={relabelToast} onDone={clearRelabelToast} />
    <ProduceQuotaGuard projectId={projectId} />
    <VocalsGuidanceSheet
      open={vocalsGuidanceOpen}
      projectId={projectId}
      onClose={() => setVocalsGuidanceOpen(false)}
    />
    </>
  );
}
