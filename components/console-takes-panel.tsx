"use client";

/**
 * Takes identification panel — which performance is which, for one track.
 *
 * Presentational: ProducerView owns fetching/selection (selectTakeForClip
 * semantics unchanged). Rendered in-flow under the transport next to the
 * guidance panel on desktop; CSS turns it into a bottom sheet on mobile.
 * Audition uses a local Audio element only — it never touches the timeline,
 * and stops on close/unmount, another row, Use/Trim, or relabel.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  TAKE_PURPOSES,
  bestTakeId as computeBestTakeId,
  formatTakePurpose,
  inferTakePurpose,
  purposeConfirmation,
  type TakePurposeId,
  formatTakeContext,
  formatTakeDate,
  formatTakeDuration,
  formatTakeLabel,
  isTakeOnTimeline,
  sortTakesChronological,
  takeDisplayNumber,
  type ConsoleTakeLike,
  type TakeClipLike,
  type TakeLayerLike,
} from "@/lib/console-takes";

export type ConsoleTakesPanelProps<T extends ConsoleTakeLike = ConsoleTakeLike> = {
  layer: TakeLayerLike & { id: string };
  takes: readonly T[];
  clips?: readonly TakeClipLike[];
  selectedClipId?: string | null;
  /** Ranked winner from a fresh Best-take comparison; undefined = derive from persisted analysis. */
  highlightBestId?: string | null;
  loading?: boolean;
  comparingBest?: boolean;
  error?: string | null;
  /** Take currently being applied via Use, if any. */
  applyingTakeId?: string | null;
  onUse: (take: T) => void;
  onTrim: (take: T) => void;
  onRetry: () => void;
  onClose: () => void;
  /** Empty-state next action (e.g. record on this track). */
  onEmptyAction?: () => void;
  emptyActionLabel?: string;
  /** "What is this take?" — detailed relabel picker (section / full song), when provided. */
  onRelabelTrack?: (taskId: string) => void;
  /**
   * One-tap purpose correction. Purpose is track-level (every take here shares
   * it) and drives Produce/mix treatment. Resolve true when saved.
   */
  onPurposeChange?: (purpose: TakePurposeId) => Promise<boolean>;
  /** Called before audition starts so the host can stop transport playback. */
  onAuditionStart?: () => void;
};

export function ConsoleTakesPanel<T extends ConsoleTakeLike = ConsoleTakeLike>({
  layer,
  takes,
  clips = [],
  selectedClipId = null,
  highlightBestId,
  loading = false,
  comparingBest = false,
  error = null,
  applyingTakeId = null,
  onUse,
  onTrim,
  onRetry,
  onClose,
  onEmptyAction,
  emptyActionLabel = "Record on this track",
  onRelabelTrack,
  onPurposeChange,
  onAuditionStart,
}: ConsoleTakesPanelProps<T>) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [auditionId, setAuditionId] = useState<string | null>(null);
  const [auditionErrorId, setAuditionErrorId] = useState<string | null>(null);
  const [purposeSaving, setPurposeSaving] = useState<TakePurposeId | null>(null);
  const [purposeError, setPurposeError] = useState<string | null>(null);
  const [purposeSaved, setPurposeSaved] = useState<string | null>(null);
  const bestRowRef = useRef<HTMLLIElement | null>(null);

  const bestId = highlightBestId !== undefined ? highlightBestId : computeBestTakeId(takes);
  // Newest first — the take you just recorded is the one you're identifying.
  const ordered = useMemo(() => sortTakesChronological(takes).reverse(), [takes]);
  const context = formatTakeContext(layer);
  const purposeInfo = inferTakePurpose(layer);
  const purposeText = formatTakePurpose(purposeInfo);
  const selectionDiffers = ordered.some(
    (t) => t.is_selected && !isTakeOnTimeline(t, clips, selectedClipId)
  );

  function stopAudition() {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audioRef.current = null;
    }
    setAuditionId(null);
  }

  // Stop on unmount (panel close removes it from the tree).
  useEffect(() => {
    return () => {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        audioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // A fresh Best-take comparison lands on its winner; nothing auto-applies.
  useEffect(() => {
    if (highlightBestId && !comparingBest) {
      bestRowRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [highlightBestId, comparingBest]);

  function toggleAudition(take: T) {
    if (auditionId === take.id) {
      stopAudition();
      return;
    }
    stopAudition();
    setAuditionErrorId(null);
    onAuditionStart?.();
    const audio = new Audio(take.audio_url || `/api/recordings/${take.id}/audio`);
    audio.preload = "auto";
    audio.onended = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setAuditionId(null);
      }
    };
    audio.onerror = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setAuditionId(null);
        setAuditionErrorId(take.id);
      }
    };
    audioRef.current = audio;
    setAuditionId(take.id);
    void audio.play().catch(() => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setAuditionId(null);
        setAuditionErrorId(take.id);
      }
    });
  }

  async function choosePurpose(purpose: TakePurposeId) {
    if (!onPurposeChange || purposeSaving) return;
    setPurposeSaving(purpose);
    setPurposeError(null);
    setPurposeSaved(null);
    try {
      const ok = await onPurposeChange(purpose);
      if (ok) {
        setPurposeSaved(
          purposeConfirmation({ ...purposeInfo, purpose, source: "confirmed" })
        );
      } else {
        setPurposeError("Couldn’t save what this take is — try again.");
      }
    } catch {
      setPurposeError("Couldn’t save what this take is — try again.");
    } finally {
      setPurposeSaving(null);
    }
  }

  const close = () => {
    stopAudition();
    onClose();
  };

  return (
    <div className="ap-takes-root">
      <button type="button" className="ap-takes-backdrop" aria-label="Close takes" onClick={close} />
      <section
        className="ap-takes-panel"
        role="dialog"
        aria-label={`Takes for ${context || layer.label || "track"}`}
        data-testid="console-takes-panel"
      >
        <div className="ap-takes-head">
          <div className="ap-takes-head-text">
            <span className="ap-takes-eyebrow">Takes</span>
            <strong className="ap-takes-title">{context || layer.label || "Track"}</strong>
            <span className="ap-takes-subtitle">
              {loading
                ? "Loading saved takes…"
                : error
                  ? "Could not load takes"
                  : ordered.length === 1
                    ? "1 saved take"
                    : `${ordered.length} saved takes`}
              {selectionDiffers ? " · ● is on the timeline; “Selected” is the saved selection" : ""}
            </span>
          </div>
          {onRelabelTrack ? (
            <button
              type="button"
              className="ap-takes-relabel"
              onClick={() => {
                stopAudition();
                onRelabelTrack(layer.id);
              }}
            >
              What is this take?
            </button>
          ) : null}
          <button type="button" className="ap-takes-close" aria-label="Close takes" onClick={close}>
            ×
          </button>
        </div>

        <div
          className={`ap-takes-purpose${purposeInfo.source === "unknown" ? " is-unknown" : ""}`}
          data-testid="console-takes-purpose"
        >
          <p className="ap-takes-purpose-line">
            {purposeInfo.source === "unknown" ? (
              <strong>AP doesn’t know what this is yet — tag it so it mixes right.</strong>
            ) : purposeInfo.source === "confirmed" ? (
              <>
                AP mixes this as: <strong>{purposeText}</strong>
              </>
            ) : (
              <>
                AP thinks: <strong>{purposeText}</strong>
              </>
            )}
          </p>
          <p className="ap-takes-purpose-hint">
            Tell AP what this take is so it mixes it right — lead front, harmonies tucked
            wide, ad-libs spaced.
            {onPurposeChange
              ? purposeInfo.source === "confirmed"
                ? " Tap a chip to change it; it applies to every take on this track."
                : " Tap to confirm or correct; it applies to every take on this track."
              : ""}
          </p>
          {onPurposeChange ? (
            <div className="ap-takes-purpose-chips" role="group" aria-label="What is this take for?">
              {TAKE_PURPOSES.map((option) => {
                const active = purposeInfo.purpose === option.id;
                const saving = purposeSaving === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`ap-takes-purpose-chip${active ? " is-active" : ""}${
                      active && purposeInfo.source === "inferred" ? " is-inferred" : ""
                    }`}
                    aria-pressed={active}
                    aria-label={`This take is ${option.label}${
                      purposeInfo.section ? ` for ${purposeInfo.section}` : ""
                    }`}
                    disabled={purposeSaving != null}
                    onClick={() => void choosePurpose(option.id)}
                  >
                    {saving ? "Saving…" : option.label}
                    {purposeInfo.section && active ? ` · ${purposeInfo.section}` : ""}
                  </button>
                );
              })}
            </div>
          ) : null}
          {purposeSaved ? (
            <p className="ap-takes-purpose-saved" role="status">
              {purposeSaved}
            </p>
          ) : null}
          {purposeError ? (
            <p className="ap-takes-purpose-error" role="alert">
              {purposeError}
            </p>
          ) : null}
        </div>

        {comparingBest ? (
          <p className="ap-takes-note" role="status">
            Comparing takes… ★ will mark the best one — nothing changes until you tap Use.
          </p>
        ) : null}

        {loading ? (
          <div className="ap-takes-skeleton" role="status" aria-label="Loading takes">
            {[0, 1, 2].map((i) => (
              <div key={i} className="ap-takes-skeleton-row" aria-hidden="true">
                <span className="ap-takes-skeleton-play" />
                <span className="ap-takes-skeleton-lines">
                  <span />
                  <span />
                </span>
                <span className="ap-takes-skeleton-btn" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="ap-takes-state" role="alert">
            <p>{error}</p>
            <button type="button" className="ap-takes-action ap-takes-action--primary" onClick={onRetry}>
              Retry
            </button>
          </div>
        ) : ordered.length === 0 ? (
          <div className="ap-takes-state">
            <p>
              No saved takes on this track yet. Record one and it will appear here with its
              section, length and time.
            </p>
            {onEmptyAction ? (
              <button
                type="button"
                className="ap-takes-action ap-takes-action--primary"
                onClick={() => {
                  stopAudition();
                  onEmptyAction();
                }}
              >
                {emptyActionLabel}
              </button>
            ) : null}
          </div>
        ) : (
          <ul className="ap-takes-list">
            {ordered.map((take) => {
              const number = takeDisplayNumber(take, takes);
              const onTimeline = isTakeOnTimeline(take, clips, selectedClipId);
              const isBest = bestId === take.id;
              const duration = formatTakeDuration(take.duration_ms);
              const date = formatTakeDate(take.created_at);
              const meta = [context, duration, date].filter(Boolean).join(" · ");
              const label = formatTakeLabel(take, layer, {
                takes,
                clips,
                selectedClipId,
                bestTakeId: bestId,
              });
              const applying = applyingTakeId === take.id;
              const auditioning = auditionId === take.id;
              return (
                <li
                  key={take.id}
                  ref={isBest ? bestRowRef : undefined}
                  className={`ap-takes-row${isBest ? " is-best" : ""}${onTimeline ? " is-on-timeline" : ""}`}
                  aria-label={label}
                  title={label}
                >
                  <button
                    type="button"
                    className="ap-takes-play"
                    aria-label={auditioning ? `Stop auditioning take ${number}` : `Audition take ${number}`}
                    aria-pressed={auditioning}
                    onClick={() => toggleAudition(take)}
                  >
                    <span aria-hidden="true">{auditioning ? "■" : "▶"}</span>
                  </button>
                  <div className="ap-takes-row-text">
                    <div className="ap-takes-row-title">
                      <strong>Take {number}</strong>
                      {purposeText ? (
                        <span className="ap-takes-badge is-purpose">{purposeText}</span>
                      ) : (
                        <span className="ap-takes-badge is-unknown">Purpose unknown</span>
                      )}
                      {isBest ? <span className="ap-takes-badge is-best">★ Best</span> : null}
                      {onTimeline ? (
                        <span className="ap-takes-badge is-on-timeline">● On timeline</span>
                      ) : null}
                      {take.is_selected && !onTimeline ? (
                        <span className="ap-takes-badge">Selected</span>
                      ) : null}
                    </div>
                    <div className="ap-takes-row-meta">
                      {meta || "Saved vocal"}
                      {auditionErrorId === take.id ? (
                        <span className="ap-takes-row-error"> · Couldn’t play this take</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="ap-takes-row-actions">
                    <button
                      type="button"
                      className="ap-takes-action"
                      disabled={onTimeline || applying || applyingTakeId != null}
                      aria-label={
                        onTimeline ? `Take ${number} is already on the timeline` : `Use take ${number} in full`
                      }
                      onClick={() => {
                        stopAudition();
                        onUse(take);
                      }}
                    >
                      {applying ? "Using…" : "Use"}
                    </button>
                    <button
                      type="button"
                      className="ap-takes-action ap-takes-action--primary"
                      disabled={applyingTakeId != null}
                      aria-label={`Trim a phrase from take ${number}`}
                      onClick={() => {
                        stopAudition();
                        onTrim(take);
                      }}
                    >
                      Trim
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
