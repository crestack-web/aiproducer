"use client";

/**
 * Per-track vocal guidance — ONE part at a time, for the track the artist
 * clicked to record (Console) or the current part (Booth).
 *
 * Replaces the old stacked all-parts modal: coaching text comes from
 * GET /api/projects/:id/vocals-guidance (model-generated, cached on the
 * project; static PART_COACH shown instantly and kept if the fetch fails),
 * and the "Hear example" Lyria vocal is only requested when the artist taps
 * it — clicking tracks never triggers paid generation. Both are cached in
 * project scope for coaching; vocal examples use a durable shared cache.
 */
import { useEffect, useRef, useState } from "react";
import {
  normalizeVocalsGuidanceParts,
  staticVocalsGuidance,
  type PartGuidance,
  type VocalGuidancePart,
} from "@/lib/vocals-guidance/prompt";
import {
  GUIDANCE_PART_LABEL,
  guidanceContextLine,
  resolveTrackGuidancePart,
  type TrackGuidanceInput,
} from "@/lib/vocals-guidance/track-guidance";

type PartsMap = Record<VocalGuidancePart, PartGuidance>;

/** One coaching fetch per project per page load, shared by every track. */
const guidanceCache = new Map<string, Promise<PartsMap | null>>();

function loadGuidance(projectId: string): Promise<PartsMap | null> {
  const hit = guidanceCache.get(projectId);
  if (hit) return hit;
  const req = fetch(`/api/projects/${projectId}/vocals-guidance`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Request failed"))))
    .then((j) => {
      const entries = normalizeVocalsGuidanceParts(j);
      if (!entries.length) return null;
      const map = {} as PartsMap;
      for (const e of entries) map[e.part] = { what: e.what, steps: e.steps, example: e.example };
      return map;
    })
    .catch(() => {
      // Let a later open retry instead of pinning a failure for the session.
      guidanceCache.delete(projectId);
      return null;
    });
  guidanceCache.set(projectId, req);
  return req;
}

/**
 * Coaching for one part. Static copy renders immediately; model copy for
 * this project replaces it when it arrives. Only fetches while `active`.
 */
export function usePartGuidance(
  projectId: string,
  part: VocalGuidancePart,
  active: boolean
): PartGuidance {
  const [parts, setParts] = useState<PartsMap | null>(null);
  useEffect(() => {
    if (!active || !projectId) return;
    let cancelled = false;
    void loadGuidance(projectId).then((p) => {
      if (!cancelled && p) setParts(p);
    });
    return () => {
      cancelled = true;
    };
  }, [active, projectId]);
  return parts?.[part] || staticVocalsGuidance()[part];
}

/** Playback-only controls; audio delivery cannot prevent determined copying. */
export function ExampleVocalPlayer({ url, part, onExpired }: {
  url: string; part: VocalGuidancePart; onExpired: () => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playError, setPlayError] = useState(false);
  const label = `${GUIDANCE_PART_LABEL[part]} example vocal`;
  const clock = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
  async function toggle() {
    const el = audio.current;
    if (!el) return;
    setPlayError(false);
    if (!el.paused) el.pause();
    else try { await el.play(); } catch { setPlayError(true); }
  }
  return (
    <div className="ap-example-player" role="group" aria-label={label} onContextMenu={(event) => event.preventDefault()}>
      <audio ref={audio} src={url} preload="metadata" controlsList="nodownload noremoteplayback"
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onTimeUpdate={() => setTime(audio.current?.currentTime || 0)}
        onLoadedMetadata={() => { const value = audio.current?.duration; setDuration(value && Number.isFinite(value) ? value : 0); }}
        onError={onExpired} />
      <button type="button" className="ap-example-toggle" onClick={() => void toggle()} aria-label={`${playing ? "Pause" : "Play"} ${label}`}>
        {playing ? "Ⅱ" : "▶"}
      </button>
      <div className="ap-example-main">
        <span className="ap-example-label">{GUIDANCE_PART_LABEL[part]} · Vocal example</span>
        <input type="range" aria-label={`Seek ${label}`} min={0} max={duration || 1} step={0.1} value={Math.min(time, duration || 1)} disabled={!duration}
          onChange={(event) => { const value = Number(event.target.value); if (audio.current) audio.current.currentTime = value; setTime(value); }} />
        {playError ? <span role="alert">Playback could not start. Tap play to retry.</span> : null}
      </div>
      <span className="ap-example-time">{clock(time)} / {clock(duration)}</span>
    </div>
  );
}

export function HearExampleButton({
  projectId,
  part,
  className,
}: {
  projectId: string;
  part: VocalGuidancePart;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const requestVersion = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Switching tracks reuses any example already created for that part.
  useEffect(() => {
    requestVersion.current += 1;
    setUrl(null);
    setError(null);
    setLoading(false);
    return () => { requestVersion.current += 1; };
  }, [projectId, part]);

  async function hearExample() {
    if (loading || url) return;
    setLoading(true);
    setError(null);
    const version = requestVersion.current;
    try {
      const r = await fetch(`/api/projects/${projectId}/vocals-guidance/example`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ part }),
      });
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !j.url) throw new Error(j.error || "Could not create example");
      if (version === requestVersion.current) setUrl(j.url);
    } catch (e) {
      if (version === requestVersion.current) setError(e instanceof Error ? e.message : "Could not load example");
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }

  if (url) {
    return (
      <ExampleVocalPlayer key={`${projectId}:${part}:${url}`} url={url} part={part} onExpired={() => {
        setUrl(null);
        setError("Playback link expired or unavailable. Tap Hear example to reload the saved example.");
      }} />
    );
  }
  return (
    <>
      <button
        type="button"
        className={className || "ap-guidance-hear"}
        disabled={loading}
        onClick={() => void hearExample()}
      >
        {loading
          ? "Loading shared example…"
          : `▶ Hear ${GUIDANCE_PART_LABEL[part].toLowerCase()} example`}
      </button>
      {error ? <p className="ap-guidance-error">{error}</p> : null}
    </>
  );
}

export type GuidanceTrack = TrackGuidanceInput & {
  id: string;
  label: string;
  /** Section lyric / recording instruction from the song plan, if any. */
  lyric?: string | null;
};

/**
 * Console panel: in-flow under the transport (never a modal/backdrop), so
 * selection, dragging and the Record button stay reachable. Dismissible;
 * the AI guide toggle in the header turns guidance off entirely.
 */
export function TrackVocalGuidancePanel({
  projectId,
  track,
  tempoBpm,
  onDismiss,
  onDisable,
}: {
  projectId: string;
  track: GuidanceTrack;
  tempoBpm?: number | null;
  onDismiss: () => void;
  onDisable: () => void;
}) {
  const resolved = resolveTrackGuidancePart(track);
  const guidance = usePartGuidance(projectId, resolved.part, true);
  const context = guidanceContextLine({ sectionLabel: track.sectionLabel, tempoBpm });

  return (
    <section
      className="ap-track-guidance"
      data-testid="console-track-guidance"
      aria-label={`Recording guidance for ${track.label}`}
    >
      <div className="ap-track-guidance-head">
        <span className="ap-track-guidance-eyebrow">AI guidance</span>
        <strong className="ap-track-guidance-title">
          {track.label}
          <span className="ap-track-guidance-role">
            {" · "}
            {resolved.roleLabel}
            {resolved.source === "name" ? " (from track name)" : ""}
            {resolved.source === "generic" ? " — rename or relabel this track for part-specific guidance" : ""}
          </span>
        </strong>
        {context ? <span className="ap-track-guidance-context">{context}</span> : null}
        <span className="ap-track-guidance-actions">
          <button type="button" className="ap-track-guidance-off" onClick={onDisable}>
            Turn off
          </button>
          <button
            type="button"
            className="ap-track-guidance-close"
            aria-label="Dismiss guidance"
            onClick={onDismiss}
          >
            ×
          </button>
        </span>
      </div>
      <div className="ap-track-guidance-body">
        <div className="ap-track-guidance-main">
          <p className="ap-track-guidance-what">{guidance.what}</p>
          <ol className="ap-track-guidance-steps">
            {guidance.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          {track.lyric ? (
            <p className="ap-track-guidance-lyric">
              <span>Your line: </span>“{track.lyric}”
            </p>
          ) : null}
        </div>
        <div className="ap-track-guidance-side">
          <p className="ap-track-guidance-example">
            <strong>Example: </strong>
            {guidance.example}
          </p>
          <HearExampleButton projectId={projectId} part={resolved.part} />
          <p className="ap-track-guidance-ready">Press Record when ready.</p>
        </div>
      </div>
    </section>
  );
}
