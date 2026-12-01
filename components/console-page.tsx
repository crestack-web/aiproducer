"use client";

/**
 * Studio (control) page — /app/console/[id]
 * Same project as Booth (/app/studio/[id]): recording_tasks, takes, FX, clips.
 */

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ProducerView,
  DEFAULT_TRACK_FX,
  type ProducerLayer,
  type ProducerSection,
  type TrackFx,
} from "@/components/producer-view";
import { isConsoleOwned, normalizeEditMode } from "@/lib/edit-ownership";
import { ConsoleHandoffSheet } from "@/components/booth/console-handoff-sheet";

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

export default function ConsolePage({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("Session");
  const [tempo, setTempo] = useState<number | null>(null);
  const [beatUrl, setBeatUrl] = useState<string | null>(null);
  const [beatDurationMs, setBeatDurationMs] = useState<number | null>(null);
  const [layers, setLayers] = useState<ProducerLayer[]>([]);
  const [sections, setSections] = useState<ProducerSection[]>([]);
  const [hasMaster, setHasMaster] = useState(false);
  /** Song still owned by Booth: ask before the one-way hand-off. */
  const [needsHandoff, setNeedsHandoff] = useState(false);
  const [handingOff, setHandingOff] = useState(false);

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
      }
      if (tr.ok) {
        const tj = await tr.json();
        const tasks = (tj.tasks || []) as TaskRow[];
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

  if (needsHandoff) {
    return (
      <ConsoleHandoffSheet
        open
        songTitle={title}
        busy={handingOff}
        onConfirm={() => void confirmHandoff()}
        onCancel={() => router.push(`/app/studio/${projectId}`)}
      />
    );
  }

  if (loading) {
    return (
      <div style={{ minHeight: "100dvh", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", placeItems: "center", padding: 24, boxSizing: "border-box", overflowX: "hidden", background: "#0B0A0F", color: "#9B96A3", fontFamily: "system-ui, sans-serif", textAlign: "center" }}>
        <div style={{ minWidth: 0, maxWidth: 360, width: "100%" }}>Opening Console…</div>
      </div>
    );
  }
  if (error) {
    return (
      <div style={{ minHeight: "100dvh", display: "grid", placeItems: "center", background: "#0B0A0F", color: "#F4F1EC", fontFamily: "system-ui, sans-serif", padding: 24, textAlign: "center" }}>
        <div>
          <p style={{ color: "#F07167", overflowWrap: "anywhere" }}>{error}</p>
          <button type="button" onClick={() => router.push(`/app/studio/${projectId}`)} style={{ marginTop: 16, padding: "10px 16px", borderRadius: 999, border: "none", background: "#C17A12", color: "#0B0A0F", fontWeight: 700, cursor: "pointer" }}>
            Back to Booth
          </button>
        </div>
      </div>
    );
  }

  return (
    <ProducerView
      projectId={projectId}
      projectTitle={title}
      beatUrl={beatUrl}
      beatDurationMs={beatDurationMs}
      sections={sections}
      layers={layers}
      tempoBpm={tempo}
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
  );
}
