"use client";

import type { CSSProperties } from "react";
import { STUDIO_LOGO_URL } from "@/lib/brand";

const CSS = `
@keyframes ap-shimmer { 0% { background-position: -200% 0; } 100% { background-position: 200% 0; } }
@keyframes ap-fade-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.ap-skel {
  background: linear-gradient(90deg, rgba(255,255,255,0.04) 0%, rgba(255,255,255,0.10) 40%, rgba(255,255,255,0.04) 80%);
  background-size: 200% 100%;
  animation: ap-shimmer 1.4s ease-in-out infinite;
  border-radius: 10px;
}
.ap-loading-wrap { animation: ap-fade-in 240ms ease both; }
@media (prefers-reduced-motion: reduce) { .ap-skel { animation: none !important; } }
`;

export function LoadingStyles() {
  return <style>{CSS}</style>;
}

export function SkeletonCardGrid({ count = 4, style }: { count?: number; style?: CSSProperties }) {
  return (
    <>
      <LoadingStyles />
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="ap-loading-wrap" style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0, ...style }} aria-hidden>
          <div className="ap-skel" style={{ width: "100%", aspectRatio: "1 / 1", borderRadius: 16 }} />
          <div className="ap-skel" style={{ height: 12, width: "72%", borderRadius: 6 }} />
          <div className="ap-skel" style={{ height: 10, width: "44%", borderRadius: 6 }} />
        </div>
      ))}
      <span role="status" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Loading</span>
    </>
  );
}

export function SkeletonRows({ count = 4 }: { count?: number }) {
  return (
    <div role="status" aria-label="Loading" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <LoadingStyles />
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="ap-loading-wrap"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: 10,
            borderRadius: 16,
            border: "1px solid rgba(255,255,255,0.06)",
            background: "rgba(255,255,255,0.02)",
          }}
        >
          <div className="ap-skel" style={{ width: 48, height: 48, borderRadius: 12, flexShrink: 0 }} />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="ap-skel" style={{ height: 12, width: `${60 - i * 6}%`, borderRadius: 6 }} />
            <div className="ap-skel" style={{ height: 10, width: "32%", borderRadius: 6 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The one AP Studio loading state: the logo at the centre of a spinning gold
 * "record" ring, with sound-wave ripples radiating out and a live waveform
 * underneath. Used for every full-page / route loading fallback.
 */
const LOADER_CSS = `
@keyframes ap-ld-spin { to { transform: rotate(360deg); } }
@keyframes ap-ld-ripple { 0% { transform: scale(0.72); opacity: 0.55; } 100% { transform: scale(1.9); opacity: 0; } }
@keyframes ap-ld-breathe { 0%,100% { transform: scale(1); filter: drop-shadow(0 0 10px rgba(205,137,33,0.35)); } 50% { transform: scale(1.045); filter: drop-shadow(0 0 22px rgba(205,137,33,0.7)); } }
@keyframes ap-ld-wave { 0%,100% { transform: scaleY(0.22); } 50% { transform: scaleY(1); } }
@keyframes ap-ld-in { from { opacity: 0; transform: translateY(6px) scale(0.98); } to { opacity: 1; transform: none; } }
@keyframes ap-ld-dots { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75%,100% { content: "..."; } }
.ap-ld { animation: ap-ld-in 320ms ease both; display: flex; flex-direction: column; align-items: center; gap: 22px; }
.ap-ld-stage { position: relative; display: grid; place-items: center; }
.ap-ld-ring { position: absolute; inset: 0; border-radius: 50%;
  background: conic-gradient(from 0deg, rgba(205,137,33,0) 0deg, rgba(205,137,33,0.15) 120deg, #E9A93B 300deg, #FFE3A3 340deg, rgba(205,137,33,0) 360deg);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2px));
          mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2px));
  animation: ap-ld-spin 1.15s linear infinite; }
.ap-ld-groove { position: absolute; inset: 9px; border-radius: 50%;
  background: repeating-radial-gradient(circle, rgba(255,255,255,0.035) 0 1px, transparent 1px 4px), radial-gradient(circle, #15120c 0%, #0a0907 70%);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,0.06); animation: ap-ld-spin 6s linear infinite; }
.ap-ld-ripple { position: absolute; inset: 9px; border-radius: 50%; border: 1.5px solid rgba(233,169,59,0.55); animation: ap-ld-ripple 2.4s cubic-bezier(.2,.6,.3,1) infinite; }
.ap-ld-logo { position: relative; border-radius: 22%; object-fit: cover; animation: ap-ld-breathe 2.4s ease-in-out infinite; }
.ap-ld-wave { display: flex; align-items: center; gap: 4px; height: 24px; }
.ap-ld-wave span { width: 3px; height: 100%; border-radius: 3px; background: linear-gradient(180deg, #FFE3A3, #CD8921); transform-origin: center; animation: ap-ld-wave 1.1s ease-in-out infinite; }
.ap-ld-label { font: 600 13px/1.2 Inter, system-ui, sans-serif; letter-spacing: 0.02em; color: #B8AE9C; }
.ap-ld-label::after { content: "..."; display: inline-block; width: 1.2em; text-align: left; animation: ap-ld-dots 1.6s steps(1) infinite; }
@media (prefers-reduced-motion: reduce) {
  .ap-ld-ring { animation-duration: 4s; }
  .ap-ld-groove, .ap-ld-ripple, .ap-ld-logo, .ap-ld-wave span, .ap-ld-label::after { animation: none !important; }
  .ap-ld-ripple { opacity: 0; }
}
`;

const WAVE_DELAYS = [0.0, 0.18, 0.36, 0.54, 0.72, 0.54, 0.36, 0.18, 0.0];

export function ApLoader({
  label = "Loading your studio",
  size = 72,
  fullScreen = true,
}: {
  label?: string;
  size?: number;
  fullScreen?: boolean;
}) {
  const stage = Math.round(size * 1.9);
  const body = (
    <div className="ap-ld">
      <div className="ap-ld-stage" style={{ width: stage, height: stage }} aria-hidden>
        <span className="ap-ld-ripple" />
        <span className="ap-ld-ripple" style={{ animationDelay: "0.8s" }} />
        <span className="ap-ld-ripple" style={{ animationDelay: "1.6s" }} />
        <span className="ap-ld-groove" />
        <span className="ap-ld-ring" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="ap-ld-logo" src={STUDIO_LOGO_URL} alt="" width={size} height={size} />
      </div>
      <div className="ap-ld-wave" aria-hidden>
        {WAVE_DELAYS.map((d, i) => (
          <span key={i} style={{ animationDelay: `${d}s` }} />
        ))}
      </div>
      <span className="ap-ld-label">{label}</span>
    </div>
  );
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      data-ap-loader=""
      style={
        fullScreen
          ? {
              minHeight: "100dvh",
              display: "grid",
              placeItems: "center",
              background: "radial-gradient(ellipse at 50% 38%, rgba(205,137,33,0.14), transparent 58%), #07060A",
            }
          : { display: "grid", placeItems: "center", padding: 32 }
      }
    >
      <style>{LOADER_CSS}</style>
      {body}
    </div>
  );
}

/** Full-screen route loader (kept name for existing imports) — same single design. */
export function FullPageLoader({ label = "Loading your studio" }: { label?: string }) {
  return <ApLoader label={label} />;
}
