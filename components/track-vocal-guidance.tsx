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
 * module scope per project/part so switching tracks does not refetch.
 */
import { useEffect, useState } from "react";
import {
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
    .then((j) => (j?.parts && typeof j.parts === "object" ? (j.parts as PartsMap) : null))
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

/** Example-vocal URLs already created this session, per project + part. */
const exampleCache = new Map<string, string>();

export function HearExampleButton({
  projectId,
  part,
  className,
}: {
  projectId: string;
  part: VocalGuidancePart;
  className?: string;
}) {
  const cacheKey = `${projectId}:${part}`;
  const [url, setUrl] = useState<string | null>(() => exampleCache.get(cacheKey) || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Switching tracks reuses any example already created for that part.
  useEffect(() => {
    setUrl(exampleCache.get(cacheKey) || null);
    setError(null);
    setLoading(false);
  }, [cacheKey]);

  async function hearExample() {
    if (loading || url) return;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/projects/${projectId}/vocals-guidance/example`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ part }),
      });
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !j.url) throw new Error(j.error || "Could not create example");
      exampleCache.set(cacheKey, j.url);
      setUrl(j.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create example");
    } finally {
      setLoading(false);
    }
  }

  if (url) {
    return (
      <audio
        controls
        autoPlay
        src={url}
        className="ap-guidance-audio"
        aria-label={`${GUIDANCE_PART_LABEL[part]} example vocal`}
      />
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
          ? "Creating example vocal…"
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
