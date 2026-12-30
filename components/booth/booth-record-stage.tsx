"use client";

import { useState, type ReactNode } from "react";
import type { PartCoach, SetupHint } from "@/lib/booth/coach";
import type { CaptureGateResult } from "@/lib/audio/capture-gate";
import type { VocalGuidancePart } from "@/lib/vocals-guidance/prompt";
import { HearExampleButton, usePartGuidance } from "@/components/track-vocal-guidance";
import { IconClose, IconMore } from "./booth-icons";
import { ApPartDemo, ApSetupDemo } from "./ap-demo";

type Phase = "ready" | "countdown" | "recording" | "review";

/**
 * Step 3 — full-screen dark booth. Big glowing record button, 4-beat count-in,
 * live waveform and lyrics. After a take: Keep or Try again. No mixer, FX or timeline.
 */
export function BoothRecordStage({
  phase,
  sectionLabel,
  partTitle,
  lyric,
  meta,
  stepText,
  countdown,
  canRecordAgain,
  showReview,
  saving,
  canKeep,
  error,
  visualizer,
  reviewPlayer,
  onRecord,
  onStop,
  onCancelCount,
  onKeep,
  onRetry,
  onClose,
  onMore,
  coach,
  guidanceProjectId,
  guidancePart,
  aiGuideEnabled = true,
  setupTips,
  setupHint,
  onRelabel,
  captureGate,
  captureGateChecking = false,
  rawMicWarning,
  levelMeter,
  onOpenAudioSetup,
}: {
  phase: Phase;
  sectionLabel: string;
  partTitle: string;
  lyric: string | null;
  meta: string | null;
  stepText: string;
  countdown: number;
  canRecordAgain: boolean;
  showReview: boolean;
  saving: boolean;
  canKeep: boolean;
  error: string | null;
  visualizer: ReactNode;
  reviewPlayer: ReactNode;
  onRecord: () => void;
  onStop: () => void;
  onCancelCount: () => void;
  onKeep: () => void;
  onRetry: () => void;
  onClose: () => void;
  onMore: () => void;
  /** "How to record this" guidance for the current part (lead, double, harmony, ad-libs…). */
  coach?: PartCoach | null;
  /** Project + resolved part for AI coaching text and the example vocal. */
  guidanceProjectId?: string;
  guidancePart?: VocalGuidancePart;
  /** AI guidance toggle (shared with Console). Off hides the coach card. */
  aiGuideEnabled?: boolean;
  /** Short setup tips for this device / monitoring route. */
  setupTips?: string[] | null;
  /** One gentle hint after a take when the capture suggests the setup may be affecting it. */
  setupHint?: SetupHint | null;
  /** When provided, the take review offers "What is this take?" (relabel the saved take). */
  onRelabel?: () => void;
  /** Capture-gate verdict for the just-recorded take (warn/retake guidance, never blocks Keep). */
  captureGate?: CaptureGateResult | null;
  captureGateChecking?: boolean;
  /** Browser kept call-style mic processing on (from track.getSettings()). */
  rawMicWarning?: string | null;
  /** Live level meter (green zone −12…−6 dBFS), shown in count-in + recording. */
  levelMeter?: ReactNode;
  /** Opens the audio-setup modal (headphones, mic check, level, raw-mic). */
  onOpenAudioSetup?: () => void;
}) {
  const busy = phase === "recording" || phase === "countdown";
  const [guide, setGuide] = useState<"none" | "how" | "tips">("none");
  // AI coaching for THIS part only, fetched lazily when the card is opened;
  // the static coach copy shows instantly and stays if the fetch fails.
  const aiCoach = usePartGuidance(
    guidanceProjectId || "",
    guidancePart || "lead",
    aiGuideEnabled && guide === "how" && Boolean(guidanceProjectId)
  );
  const shownCoach = guidanceProjectId && guidancePart ? aiCoach : coach;
  const idle = !busy && !showReview;
  return (
    <div className="bx-stage" data-phase={phase} role="dialog" aria-label={`Recording ${sectionLabel}`}>
      <div className="bx-stage-inner">
        <div className="bx-top">
          <button type="button" className="bx-icon-btn" aria-label="Back to song plan" disabled={busy} onClick={onClose}>
            <IconClose />
          </button>
          <span className="bx-chip">{stepText}</span>
          <button type="button" className="bx-icon-btn" aria-label="More options" disabled={busy} onClick={onMore}>
            <IconMore />
          </button>
        </div>

        <div className="bx-stage-mid">
          {phase === "countdown" ? (
            <>
              <div key={countdown} className="bx-count" aria-live="assertive">
                {Math.max(1, countdown)}
              </div>
              <div className="bx-beats" aria-hidden>
                {[4, 3, 2, 1].map((b) => (
                  <i key={b} data-on={countdown <= b} />
                ))}
              </div>
              {lyric ? <p className="bx-lyric">“{lyric}”</p> : null}
              {levelMeter}
            </>
          ) : (
            <>
              <p className="bx-eyebrow">{sectionLabel}</p>
              <h1 className="bx-h1" style={{ color: "#fff" }}>{partTitle}</h1>
              {lyric ? <p className="bx-lyric">“{lyric}”</p> : null}
              {meta ? <p className="bx-stage-meta">{meta}</p> : null}
              {phase === "recording" ? <div className="bx-viz">{visualizer}</div> : null}
              {phase === "recording" ? levelMeter : null}
              {idle && onOpenAudioSetup ? (
                <div style={{ marginTop: 16 }}>
                  <button type="button" className="bx-guide-tab" onClick={onOpenAudioSetup}>
                    Audio setup · headphones &amp; mic check
                  </button>
                </div>
              ) : null}
              {idle && ((aiGuideEnabled && coach) || (setupTips && setupTips.length)) ? (
                <div className="bx-guide">
                  <div className="bx-guide-tabs" role="group" aria-label="Recording help">
                    {aiGuideEnabled && coach ? (
                      <button
                        type="button"
                        className="bx-guide-tab"
                        aria-expanded={guide === "how"}
                        onClick={() => setGuide((g) => (g === "how" ? "none" : "how"))}
                      >
                        How to record this
                      </button>
                    ) : null}
                    {setupTips && setupTips.length ? (
                      <button
                        type="button"
                        className="bx-guide-tab"
                        aria-expanded={guide === "tips"}
                        onClick={() => setGuide((g) => (g === "tips" ? "none" : "tips"))}
                      >
                        Recording tips
                      </button>
                    ) : null}
                  </div>
                  {guide === "how" && aiGuideEnabled && shownCoach ? (
                    <div className="bx-guide-card">
                      <ApPartDemo coach={coach || shownCoach} />
                      <p className="bx-guide-what">{shownCoach.what}</p>
                      <ol className="bx-guide-steps">
                        {shownCoach.steps.map((t) => (
                          <li key={t}>{t}</li>
                        ))}
                      </ol>
                      <p className="bx-guide-example">
                        <strong>AP&apos;s tip:</strong> {shownCoach.example}
                      </p>
                      {guidanceProjectId && guidancePart ? (
                        <HearExampleButton
                          projectId={guidanceProjectId}
                          part={guidancePart}
                          className="bx-guide-tab bx-guide-hear"
                        />
                      ) : null}
                    </div>
                  ) : null}
                  {guide === "tips" && setupTips ? (
                    <div className="bx-guide-card">
                      <ApSetupDemo tips={setupTips} />
                      <p className="bx-guide-what">AP&apos;s setup tips</p>
                      <ul className="bx-guide-steps">
                        {setupTips.map((t) => (
                          <li key={t}>{t}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {showReview ? (
                <div style={{ marginTop: 18, textAlign: "left" }}>
                  {reviewPlayer}
                  <p className="bx-stage-meta" style={{ textAlign: "center" }}>
                    {saving ? "Saving your take…" : "Take saved. Keep it or try again."}
                  </p>
                  {onRelabel && !saving ? (
                    <div style={{ display: "flex", justifyContent: "center", marginTop: 6 }}>
                      <button type="button" className="bx-guide-tab" onClick={onRelabel}>
                        What is this take?
                      </button>
                    </div>
                  ) : null}
                  {captureGate ? (
                    <div
                      className="bx-guide-card bx-gate"
                      data-severity={captureGate.severity}
                      role="note"
                      aria-live="polite"
                    >
                      <p className="bx-guide-what">
                        {captureGate.severity === "good" ? "✓ " : ""}
                        {captureGate.title}
                      </p>
                      <p className="bx-guide-example">{captureGate.action}</p>
                      <p className="bx-gate-detail">
                        {captureGate.detail}
                        {captureGate.severity === "warn"
                          ? " You can still Keep it — a retake is usually better than fixing it in the mix."
                          : ""}
                      </p>
                      {rawMicWarning ? <p className="bx-gate-detail">{rawMicWarning}</p> : null}
                      {captureGate.severity === "warn" && onOpenAudioSetup ? (
                        <button
                          type="button"
                          className="bx-guide-tab"
                          style={{ marginTop: 10 }}
                          onClick={onOpenAudioSetup}
                        >
                          Open audio setup
                        </button>
                      ) : null}
                    </div>
                  ) : captureGateChecking ? (
                    <p className="bx-stage-meta" style={{ textAlign: "center" }} aria-live="polite">
                      Checking your take…
                    </p>
                  ) : setupHint ? (
                    <div className="bx-guide-card bx-guide-hint" role="note">
                      <p className="bx-guide-what">{setupHint.title}</p>
                      <p className="bx-guide-example">{setupHint.body}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
          {error && !busy ? <p className="bx-error" style={{ marginTop: 16 }}>{error}</p> : null}
        </div>

        {phase === "countdown" ? (
          <button type="button" className="bx-ghost" onClick={onCancelCount}>
            Cancel
          </button>
        ) : phase === "recording" ? (
          <div className="bx-rec-wrap">
            <button type="button" className="bx-rec" data-stop="true" aria-label="Stop recording" onClick={onStop}>
              <span className="bx-rec-halo" aria-hidden="true" />
              <span className="bx-rec-orb" aria-hidden="true">
                <span className="bx-rec-stop" />
              </span>
            </button>
            <span className="bx-rec-label" data-live="true"><i /> Recording · Tap to stop</span>
          </div>
        ) : showReview ? (
          <div className="bx-review">
            <button type="button" className="bx-ghost" disabled={saving} onClick={onRetry}>
              Try again
            </button>
            <button type="button" className="bx-cta glow" disabled={saving || !canKeep} onClick={onKeep}>
              Keep
            </button>
          </div>
        ) : (
          <div className="bx-rec-wrap">
            <button
              type="button"
              className="bx-rec"
              aria-label={canRecordAgain ? "Record again" : "Record"}
              onClick={onRecord}
              data-idle="true"
            >
              <span className="bx-rec-halo" aria-hidden="true" />
              <span className="bx-rec-ring" aria-hidden="true" />
              <span className="bx-rec-spark" aria-hidden="true"><i /></span>
              <span className="bx-rec-orb" aria-hidden="true">
                <span className="bx-rec-gloss" />
                <svg className="bx-rec-mic" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="3" width="6" height="11" rx="3" />
                  <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6" />
                </svg>
              </span>
            </button>
            <span className="bx-rec-label" data-idle="true">{canRecordAgain ? "Record again" : "Tap to record"}</span>
          </div>
        )}
      </div>
    </div>
  );
}
