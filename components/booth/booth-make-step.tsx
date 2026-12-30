"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { IconBack, IconMore } from "./booth-icons";

function fmtElapsed(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Step 4 — "Make my song": preview, one button, then a progress screen. */
export function BoothMakeStep({
  producing,
  progress,
  stageText,
  error,
  preview,
  canMake,
  captureWarnings,
  onMake,
  onBack,
  onMore,
}: {
  producing: boolean;
  progress: number;
  stageText: string | null;
  error: string | null;
  preview: ReactNode;
  canMake: boolean;
  /** Capture-gate warnings for kept takes. Guidance only — never blocks Make. */
  captureWarnings?: string[] | null;
  onMake: () => void;
  onBack: () => void;
  onMore: () => void;
}) {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    if (!producing) return;
    setElapsedSec(0);
    const startedAt = Date.now();
    const id = window.setInterval(
      () => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000)),
      1000
    );
    return () => window.clearInterval(id);
  }, [producing]);

  if (producing) {
    const pct = Math.max(0, Math.min(100, Math.round(progress)));
    const heading = stageText ? stageText.replace(/…$/, "") : "Mixing and mastering";
    return (
      <div className="bx">
        <div className="bx-make" aria-live="polite">
          <p className="bx-eyebrow">Making your song</p>
          <div className="bx-orb" aria-hidden />
          <div className="bx-pct">{progress > 0 ? `${pct}%` : "…"}</div>
          <h1 className="bx-h1">{heading}</h1>
          <p className="bx-sub">This takes a minute or two. Your song will land in your Library.</p>
          <div
            role="progressbar"
            aria-label="Produce progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            style={{
              width: "100%",
              maxWidth: 360,
              height: 8,
              borderRadius: 999,
              background: "rgba(244,241,236,0.12)",
              overflow: "hidden",
              margin: "4px auto 12px",
            }}
          >
            <div
              style={{
                width: `${pct}%`,
                height: "100%",
                borderRadius: 999,
                background: "linear-gradient(90deg, #FFB089, #E7A961)",
                transition: "width 600ms ease",
              }}
            />
          </div>
          <p style={{ margin: "0 0 18px", fontSize: 13, opacity: 0.75, fontVariantNumeric: "tabular-nums" }}>
            {fmtElapsed(elapsedSec)} elapsed
          </p>
          {error ? <p className="bx-error">{error}</p> : null}
          <p className="bx-sub" style={{ marginBottom: 12 }}>
            Safe to leave — find it in your Library when it&apos;s ready.
          </p>
          <Link
            href="/app?tab=library"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              minHeight: 48,
              padding: "0 24px",
              borderRadius: 999,
              border: "1px solid rgba(123,235,212,0.55)",
              color: "#7BEBD4",
              fontWeight: 600,
              fontSize: 14,
              textDecoration: "none",
            }}
          >
            Go to Library
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="bx">
      <div className="bx-top">
        <button type="button" className="bx-icon-btn" aria-label="Back to song plan" onClick={onBack}>
          <IconBack />
        </button>
        <span className="bx-chip">Preview</span>
        <button type="button" className="bx-icon-btn" aria-label="More options" onClick={onMore}>
          <IconMore />
        </button>
      </div>
      <p className="bx-eyebrow">Almost there</p>
      <h1 className="bx-h1">Hear it together</h1>
      <p className="bx-sub">Your beat with every part you kept. Happy? Make your song.</p>
      {error ? <p className="bx-error">{error}</p> : null}
      {captureWarnings && captureWarnings.length ? (
        <div className="bx-make-warnings" role="note">
          <p>
            <strong>Before you make it:</strong>{" "}
            {captureWarnings.length === 1
              ? "one take was flagged by the capture check."
              : `${captureWarnings.length} takes were flagged by the capture check.`}{" "}
            You can still make your song — retaking these parts usually sounds better than
            fixing them in the mix.
          </p>
          <ul>
            {captureWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {preview}
      <div className="bx-dock">
        <div className="bx-dock-inner">
          <button type="button" className="bx-cta glow" disabled={!canMake} onClick={onMake}>
            Make my song
          </button>
        </div>
      </div>
    </div>
  );
}
