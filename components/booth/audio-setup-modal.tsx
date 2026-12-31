"use client";

import { useEffect, useRef, useState } from "react";
import { MicInputPicker, SpeakerOutputPicker } from "@/components/mic-input-picker";
import { CaptureLevelMeter } from "./capture-level-meter";
import {
  assessRawMicSettings,
  type CaptureGateResult,
  type RawMicAssessment,
} from "@/lib/audio/capture-gate";
import { buildMusicMicConstraints, formatMicOpenError } from "@/lib/audio/recording-engine";
import { classifyMonitorMode } from "@/lib/audio/speaker-monitor-duck";
// Self-contained styles: the Console (producer-view) reuses this modal but
// does not load Booth's stylesheet through components/booth/index.ts.
import "./booth.css";

/** Headphones guidance for the current monitor route (Booth + Console). */
export function headphonesPromptForOutput(selectedSpeakerId: string): string {
  const monitorMode = classifyMonitorMode(selectedSpeakerId);
  if (monitorMode === "PHONE_SPEAKER") {
    return "The beat is playing out of the speaker, so the mic will hear it too. Headphones keep the beat out of your vocal — then hold the phone 15–20 cm away, slightly off-axis, in a quiet, soft room.";
  }
  if (monitorMode === "AIRPODS" || monitorMode === "BLUETOOTH") {
    return "Bluetooth can lag and its mic sounds muffled — wired headphones plus the phone mic usually record cleaner. Hold the phone 15–20 cm away, slightly off-axis.";
  }
  return "Headphones keep the beat out of the mic so only your voice is recorded. Hold the phone 15–20 cm away, slightly off-axis, and turn off fans/AC if you can.";
}

/**
 * Audio setup as a modal flow (capture gate): headphones prompt, mic/speaker
 * pickers, a live mic check with the green-zone level meter, raw-mic
 * verification from track.getSettings(), and retake guidance from the last
 * take's verdict. Accessible dialog: focus trap, Escape/backdrop/close,
 * focus restored to the opener, mobile bottom-sheet / desktop card.
 * Closing never blocks recording — it can be reopened any time.
 */
export function AudioSetupModal({
  open,
  onClose,
  headphonesPrompt,
  selectedMicId,
  onMicSelect,
  selectedSpeakerId,
  onSpeakerSelect,
  monitorSpeakers = false,
  disabled = false,
  rawMicWarning,
  lastGate,
}: {
  open: boolean;
  onClose: () => void;
  headphonesPrompt: string;
  selectedMicId: string;
  onMicSelect: (deviceId: string) => void;
  selectedSpeakerId: string;
  onSpeakerSelect: (deviceId: string) => void;
  monitorSpeakers?: boolean;
  disabled?: boolean;
  /** Raw-mic warning from the last recording, if the browser kept processing on. */
  rawMicWarning?: string | null;
  /** Last take's capture-gate verdict, for retake guidance. */
  lastGate?: CaptureGateResult | null;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [checkStream, setCheckStream] = useState<MediaStream | null>(null);
  const [checkRaw, setCheckRaw] = useState<RawMicAssessment | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCheck = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCheckStream(null);
  };

  // Focus trap + Escape + scroll lock + focus restore.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const dialog = dialogRef.current;
    const focusables = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) || []
      ).filter((el) => el.getClientRects().length > 0 || el === document.activeElement);
    // Start on the close button so keyboard users can leave immediately.
    const first = focusables()[0];
    (first || dialog)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (!items.length) return;
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
      opener?.focus?.();
    };
  }, [open, onClose]);

  // Mic check stream lives only while the modal is open.
  useEffect(() => {
    if (!open) {
      stopCheck();
      setCheckRaw(null);
      setCheckError(null);
    }
    return () => stopCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  async function startCheck() {
    stopCheck();
    setCheckError(null);
    setChecking(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: buildMusicMicConstraints(selectedMicId, !monitorSpeakers),
      });
      streamRef.current = stream;
      setCheckStream(stream);
      const track = stream.getAudioTracks()[0];
      setCheckRaw(assessRawMicSettings(track?.getSettings?.() || {}));
    } catch (e) {
      // Selected mic may have vanished — retry on the default mic once.
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: buildMusicMicConstraints("", !monitorSpeakers),
        });
        streamRef.current = stream;
        setCheckStream(stream);
        const track = stream.getAudioTracks()[0];
        setCheckRaw(assessRawMicSettings(track?.getSettings?.() || {}));
        setCheckError("Selected mic unavailable — checking the default microphone.");
      } catch {
        setCheckError(formatMicOpenError(e));
      }
    } finally {
      setChecking(false);
    }
  }

  const rawStatus = checkRaw
    ? checkRaw.warning
      ? checkRaw.warning
      : checkRaw.unverified
        ? "Raw mic requested (no echo cancellation, noise suppression or auto gain). This browser doesn't report whether it honoured that."
        : "Raw mic confirmed — no call-style processing, so long notes won't duck or pump."
    : rawMicWarning || null;

  return (
    <div className="bx-modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="bx-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bx-audio-setup-title"
        aria-describedby="bx-audio-setup-sub"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bx-modal-head">
          <div>
            <h2 id="bx-audio-setup-title" className="bx-modal-title">
              Audio setup
            </h2>
            <p id="bx-audio-setup-sub" className="bx-modal-sub">
              Headphones on, phone 15–20 cm away, slightly off-axis.
            </p>
          </div>
          <button type="button" className="bx-icon-btn" aria-label="Close audio setup" onClick={onClose}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="bx-modal-body">
          <p className="bx-modal-note">{headphonesPrompt}</p>

          {lastGate && lastGate.severity === "warn" ? (
            <div className="bx-guide-card bx-gate" data-severity="warn" role="note">
              <p className="bx-guide-what">Last take: {lastGate.title}</p>
              <p className="bx-guide-example">{lastGate.action}</p>
              <p className="bx-gate-detail">
                Fix the setup here, then retake — or keep the take; this never blocks you.
              </p>
            </div>
          ) : null}

          <MicInputPicker selectedDeviceId={selectedMicId} onSelect={onMicSelect} disabled={disabled} />
          <SpeakerOutputPicker
            selectedDeviceId={selectedSpeakerId}
            onSelect={onSpeakerSelect}
            disabled={disabled}
          />

          <div className="bx-modal-check">
            <p className="bx-guide-what">Mic check</p>
            <p className="bx-guide-example">
              Sing your loudest line. Peaks should land in the green zone (−12 to −6 dBFS);
              quieter than that brings the room up with your voice, louder can clip.
            </p>
            {checkStream ? <CaptureLevelMeter stream={checkStream} /> : null}
            {rawStatus ? (
              <p className="bx-gate-detail" role="status">
                {rawStatus}
              </p>
            ) : null}
            {checkError ? (
              <p className="bx-error" role="alert" style={{ marginTop: 10 }}>
                {checkError}
              </p>
            ) : null}
            <button
              type="button"
              className="bx-guide-tab"
              style={{ marginTop: 12 }}
              disabled={disabled || checking}
              onClick={() => (checkStream ? stopCheck() : void startCheck())}
            >
              {checking ? "Opening mic…" : checkStream ? "Stop mic check" : "Check my mic"}
            </button>
          </div>

          <ul className="bx-guide-steps" style={{ marginTop: 14 }}>
            <li>Quiet, soft room beats a big echoey one — closet of clothes, curtains, bedding.</li>
            <li>Turn off fans and AC, close the window, keep the phone still.</li>
            <li>After each take we check level, noise, echo and beat bleed, and tell you one thing to fix.</li>
          </ul>
        </div>

        <button type="button" className="bx-cta glow" onClick={onClose}>
          Done — ready to record
        </button>
      </div>
    </div>
  );
}
