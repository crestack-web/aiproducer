"use client";

/**
 * Suno-style effect editor for Console track FX.
 * One panel per effect: header (name, preset stepper, live badge, remove, close),
 * a visual (curve / response / tail) and DAW-style knobs bound to real params.
 * Every knob writes its own TrackFx key; nothing is decorative.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type FxValues = Record<string, number>;
export type FxCapability = "live" | "approximate" | "produce_only" | "unsupported";

export type EffectEditorProps = {
  id: string;
  label: string;
  accent: string;
  fx: FxValues;
  /** Write one key. commit=false while dragging, true on release. */
  setKey: (key: string, value: number, commit: boolean) => void;
  /** Write several keys at once and commit. */
  applyPatch: (patch: FxValues) => void;
  presets: { id: string; label: string; fx: FxValues }[];
  capability?: FxCapability;
  /** Song tempo for the delay's Tempo mode. */
  bpm?: number | null;
  onRemove: () => void;
  onClose: () => void;
  /** Rendered for effects without a dedicated panel (e.g. Auto-Tune). */
  fallback?: React.ReactNode;
};

const TEXT = "#F4F1EC";
const MUTED = "rgba(244,241,236,0.55)";
const FAINT = "rgba(244,241,236,0.32)";
const PANEL = "#17161a";
const WELL = "#0f0e11";

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const fmtHz = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${Math.round(n)}`);
const fmtDb = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}dB`;
const pct = (n: number) => `${Math.round(n * 100)}%`;

/* ------------------------------------------------------------------ */
/* Knob                                                                */
/* ------------------------------------------------------------------ */

type KnobProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Value restored on double-tap. */
  def?: number;
  /** Log taper for frequency / time knobs. */
  log?: boolean;
  size?: "sm" | "md" | "lg";
  accent: string;
  format?: (n: number) => string;
  /** Show the value instead of the label while idle (Suno shows the main value big). */
  showValue?: boolean;
  onVal: (n: number, commit: boolean) => void;
};

function toNorm(v: number, min: number, max: number, log?: boolean) {
  if (log && min > 0) return (Math.log(v) - Math.log(min)) / (Math.log(max) - Math.log(min));
  return (v - min) / (max - min);
}
function fromNorm(t: number, min: number, max: number, log?: boolean) {
  const n = clamp(t, 0, 1);
  if (log && min > 0) return Math.exp(Math.log(min) + n * (Math.log(max) - Math.log(min)));
  return min + n * (max - min);
}

export function FxKnob({
  label,
  value,
  min,
  max,
  step = 0.01,
  def,
  log,
  size = "md",
  accent,
  format,
  showValue,
  onVal,
}: KnobProps) {
  const px = size === "lg" ? 92 : size === "sm" ? 40 : 58;
  const stroke = size === "lg" ? 7 : size === "sm" ? 4 : 5;
  const drag = useRef<{ y: number; t: number; moved: boolean } | null>(null);
  const [active, setActive] = useState(false);
  const t = clamp(toNorm(clamp(value, min, max), min, max, log), 0, 1);
  const snap = (v: number) => {
    const s = log ? Math.max(step, v / 200) : step;
    return clamp(Math.round(v / s) * s, min, max);
  };
  const r = (px - stroke) / 2 - 2;
  const c = px / 2;
  const start = 135;
  const sweep = 270;
  const arc = (from: number, to: number) => {
    const a0 = ((from - 90) * Math.PI) / 180;
    const a1 = ((to - 90) * Math.PI) / 180;
    const x0 = c + r * Math.cos(a0);
    const y0 = c + r * Math.sin(a0);
    const x1 = c + r * Math.cos(a1);
    const y1 = c + r * Math.sin(a1);
    const large = to - from > 180 ? 1 : 0;
    return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
  };
  const angle = start + 90 + t * sweep;
  const pointer = ((angle - 90) * Math.PI) / 180;
  const inner = r - stroke - (size === "lg" ? 8 : 4);
  const display = format ? format(value) : value.toFixed(2);

  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { y: e.clientY, t, moved: false };
    setActive(true);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const dy = drag.current.y - e.clientY;
    if (Math.abs(dy) > 2) drag.current.moved = true;
    const sens = e.shiftKey ? 600 : 180;
    onVal(snap(fromNorm(drag.current.t + dy / sens, min, max, log)), false);
  };
  const onUp = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const dy = drag.current.y - e.clientY;
    const sens = e.shiftKey ? 600 : 180;
    const moved = drag.current.moved;
    drag.current = null;
    setActive(false);
    if (moved) onVal(snap(fromNorm(t + 0 * dy / sens, min, max, log)), true);
  };
  const lastTap = useRef(0);
  const onClick = () => {
    const now = Date.now();
    if (now - lastTap.current < 320 && def != null) onVal(def, true);
    lastTap.current = now;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, minWidth: px, userSelect: "none" }}>
      <div
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(3))}
        aria-valuetext={display}
        tabIndex={0}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClick={onClick}
        onKeyDown={(e) => {
          const s = (max - min) / 50;
          if (e.key === "ArrowUp" || e.key === "ArrowRight") onVal(snap(value + s), true);
          if (e.key === "ArrowDown" || e.key === "ArrowLeft") onVal(snap(value - s), true);
        }}
        style={{ width: px, height: px, cursor: "ns-resize", touchAction: "none", outline: "none" }}
      >
        <svg width={px} height={px} viewBox={`0 0 ${px} ${px}`}>
          <path d={arc(start + 90, start + 90 + sweep)} stroke="rgba(255,255,255,0.09)" strokeWidth={stroke} fill="none" strokeLinecap="round" />
          {t > 0.002 ? (
            <path d={arc(start + 90, angle)} stroke={accent} strokeWidth={stroke} fill="none" strokeLinecap="round" />
          ) : null}
          <circle cx={c} cy={c} r={inner} fill="#201f24" stroke="rgba(255,255,255,0.05)" />
          <line
            x1={c + inner * 0.25 * Math.cos(pointer)}
            y1={c + inner * 0.25 * Math.sin(pointer)}
            x2={c + inner * 0.82 * Math.cos(pointer)}
            y2={c + inner * 0.82 * Math.sin(pointer)}
            stroke={accent}
            strokeWidth={size === "sm" ? 2 : 2.5}
            strokeLinecap="round"
          />
        </svg>
      </div>
      <div
        style={{
          fontSize: size === "lg" ? 15 : 11.5,
          fontWeight: size === "lg" ? 700 : 650,
          color: active || showValue ? TEXT : MUTED,
          fontVariantNumeric: "tabular-nums",
          fontFamily: showValue || active ? "ui-monospace, SFMono-Regular, Menlo, monospace" : "inherit",
          whiteSpace: "nowrap",
        }}
      >
        {active || showValue ? display : label}
      </div>
      {showValue ? <div style={{ fontSize: 10.5, color: FAINT, marginTop: -3 }}>{label}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Visuals                                                             */
/* ------------------------------------------------------------------ */

function GraphFrame({ children, height = 150 }: { children: React.ReactNode; height?: number }) {
  return (
    <div style={{ position: "relative", width: "100%", height, borderRadius: 12, background: WELL, overflow: "hidden", border: "1px solid rgba(255,255,255,0.05)" }}>
      {children}
    </div>
  );
}

function Grid({ w, h, cols = 4, rows = 4 }: { w: number; h: number; cols?: number; rows?: number }) {
  const lines: React.ReactNode[] = [];
  for (let i = 1; i < cols; i++) lines.push(<line key={`c${i}`} x1={(w * i) / cols} y1={0} x2={(w * i) / cols} y2={h} stroke="rgba(255,255,255,0.05)" />);
  for (let i = 1; i < rows; i++) lines.push(<line key={`r${i}`} x1={0} y1={(h * i) / rows} x2={w} y2={(h * i) / rows} stroke="rgba(255,255,255,0.05)" />);
  return <>{lines}</>;
}

/** Static compressor transfer curve with soft knee; threshold point is draggable. */
function CompCurve({ thresh, ratio, knee, makeup, accent, onThresh }: { thresh: number; ratio: number; knee: number; makeup: number; accent: string; onThresh: (db: number, commit: boolean) => void }) {
  const W = 300;
  const H = 160;
  const lo = -60;
  const x = (db: number) => ((db - lo) / -lo) * W;
  const y = (db: number) => H - ((db - lo) / -lo) * H;
  const out = (i: number) => {
    const k = Math.max(0.01, knee);
    let o: number;
    if (2 * (i - thresh) < -k) o = i;
    else if (2 * Math.abs(i - thresh) <= k) o = i + ((1 / ratio - 1) * (i - thresh + k / 2) ** 2) / (2 * k);
    else o = thresh + (i - thresh) / ratio;
    return Math.min(6, o + makeup);
  };
  let d = "";
  for (let i = 0; i <= 60; i++) {
    const inDb = lo + i;
    d += `${i ? "L" : "M"} ${x(inDb).toFixed(1)} ${y(out(inDb)).toFixed(1)} `;
  }
  const ref = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);
  const toDb = (clientX: number) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return thresh;
    return clamp(Math.round(lo + ((clientX - rect.left) / rect.width) * -lo), -60, 0);
  };
  return (
    <GraphFrame height={160}>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        width="100%"
        height="100%"
        style={{ touchAction: "none", cursor: "ew-resize" }}
        onPointerDown={(e) => {
          dragging.current = true;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          onThresh(toDb(e.clientX), false);
        }}
        onPointerMove={(e) => dragging.current && onThresh(toDb(e.clientX), false)}
        onPointerUp={(e) => {
          if (!dragging.current) return;
          dragging.current = false;
          onThresh(toDb(e.clientX), true);
        }}
      >
        <Grid w={W} h={H} />
        <line x1={0} y1={H} x2={W} y2={0} stroke="rgba(255,255,255,0.18)" strokeDasharray="4 4" />
        <path d={d} stroke={accent} strokeWidth={2.2} fill="none" />
        <circle cx={x(thresh)} cy={y(out(thresh))} r={5.5} fill={WELL} stroke={accent} strokeWidth={2.2} />
        <text x={x(-40)} y={H - 6} fill={FAINT} fontSize="10" textAnchor="middle">-40</text>
        <text x={x(-16)} y={H - 6} fill={FAINT} fontSize="10" textAnchor="middle">-16</text>
      </svg>
    </GraphFrame>
  );
}

/* RBJ biquad magnitude (dB) at frequency f for display. */
type Band = { type: "lowshelf" | "peaking" | "highshelf" | "highpass" | "lowpass"; f: number; q: number; g: number };
function biquadDb(b: Band, f: number, fs = 48000) {
  const A = Math.pow(10, b.g / 40);
  const w0 = (2 * Math.PI * b.f) / fs;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const alpha = sw / (2 * Math.max(0.1, b.q));
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (b.type === "peaking") {
    b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
  } else if (b.type === "lowshelf" || b.type === "highshelf") {
    const s = 2 * Math.sqrt(A) * (sw / (2 * 0.707));
    if (b.type === "lowshelf") {
      b0 = A * (A + 1 - (A - 1) * cw + s); b1 = 2 * A * (A - 1 - (A + 1) * cw); b2 = A * (A + 1 - (A - 1) * cw - s);
      a0 = A + 1 + (A - 1) * cw + s; a1 = -2 * (A - 1 + (A + 1) * cw); a2 = A + 1 + (A - 1) * cw - s;
    } else {
      b0 = A * (A + 1 + (A - 1) * cw + s); b1 = -2 * A * (A - 1 + (A + 1) * cw); b2 = A * (A + 1 + (A - 1) * cw - s);
      a0 = A + 1 - (A - 1) * cw + s; a1 = 2 * (A - 1 - (A + 1) * cw); a2 = A + 1 - (A - 1) * cw - s;
    }
  } else if (b.type === "highpass") {
    b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  } else {
    b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  }
  const w = (2 * Math.PI * f) / fs;
  const re = (c0: number, c1: number, c2: number) => c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w);
  const im = (c1: number, c2: number) => -(c1 * Math.sin(w) + c2 * Math.sin(2 * w));
  const nr = re(b0, b1, b2), ni = im(b1, b2), dr = re(a0, a1, a2), di = im(a1, a2);
  return 10 * Math.log10((nr * nr + ni * ni) / Math.max(1e-12, dr * dr + di * di));
}

function EqResponse({ bands, selected, accent, onSelect, onDrag }: { bands: Band[]; selected: number; accent: string; onSelect: (i: number) => void; onDrag: (i: number, f: number, g: number, commit: boolean) => void }) {
  const W = 300;
  const H = 160;
  const fx = (f: number) => (Math.log(f / 20) / Math.log(20000 / 20)) * W;
  const ff = (x: number) => 20 * Math.pow(1000, clamp(x / W, 0, 1));
  const gy = (g: number) => H / 2 - (g / 15) * (H / 2 - 10);
  const yg = (y: number) => clamp(((H / 2 - y) / (H / 2 - 10)) * 15, -12, 12);
  let d = "";
  for (let i = 0; i <= 120; i++) {
    const f = 20 * Math.pow(1000, i / 120);
    const g = bands.reduce((s, b) => s + biquadDb(b, f), 0);
    d += `${i ? "L" : "M"} ${fx(f).toFixed(1)} ${gy(clamp(g, -18, 18)).toFixed(1)} `;
  }
  const area = `${d} L ${W} ${H} L 0 ${H} Z`;
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const pt = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const nodes = [0, 1, 2]; // low, mid, high (editable bands)
  return (
    <GraphFrame height={160}>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        width="100%"
        height="100%"
        style={{ touchAction: "none" }}
        onPointerMove={(e) => {
          if (drag.current == null) return;
          const p = pt(e);
          onDrag(drag.current, ff(p.x), yg(p.y), false);
        }}
        onPointerUp={(e) => {
          if (drag.current == null) return;
          const p = pt(e);
          onDrag(drag.current, ff(p.x), yg(p.y), true);
          drag.current = null;
        }}
      >
        <Grid w={W} h={H} cols={6} rows={4} />
        <line x1={0} y1={H / 2} x2={W} y2={H / 2} stroke="rgba(255,255,255,0.12)" />
        <path d={area} fill={`${accent}2a`} />
        <path d={d} stroke={accent} strokeWidth={2.2} fill="none" />
        {nodes.map((i) => {
          const b = bands[i];
          const on = selected === i;
          return (
            <g key={i}>
              <circle
                cx={fx(b.f)}
                cy={gy(b.g)}
                r={on ? 8 : 6.5}
                fill={on ? accent : "#fff"}
                stroke={on ? "#fff" : "none"}
                strokeWidth={1.5}
                style={{ cursor: "grab" }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.target as Element).setPointerCapture?.(e.pointerId);
                  drag.current = i;
                  onSelect(i);
                }}
              />
              <text x={fx(b.f)} y={gy(b.g) + 3.5} fontSize="9" fontWeight="700" textAnchor="middle" fill={on ? "#111" : "#111"} style={{ pointerEvents: "none" }}>
                {i + 1}
              </text>
            </g>
          );
        })}
        {["100", "1k", "10k"].map((l, k) => (
          <text key={l} x={fx([100, 1000, 10000][k])} y={H - 5} fill={FAINT} fontSize="9.5" textAnchor="middle">{l}</text>
        ))}
      </svg>
    </GraphFrame>
  );
}

function satShape(x: number, mode: number, drive: number, bias: number) {
  const k = 1 + drive * 8;
  const v = x * k + bias * 0.5;
  switch (Math.round(mode)) {
    case 1: return clamp(v, -1, 1);
    case 2: return Math.sin(v * 1.2);
    case 3: return v >= 0 ? Math.tanh(v) : Math.tanh(v * 0.5) * 0.8;
    case 4: return Math.sin(clamp(v, -Math.PI / 2, Math.PI / 2));
    case 5: { const steps = Math.max(2, Math.round(16 - drive * 13)); return Math.round(clamp(v, -1, 1) * steps) / steps; }
    default: return Math.tanh(v);
  }
}

function DistCurve({ mode, drive, bias, mix, accent }: { mode: number; drive: number; bias: number; mix: number; accent: string }) {
  const W = 300;
  const H = 140;
  let d = "";
  for (let i = 0; i <= 100; i++) {
    const x = -1 + (2 * i) / 100;
    const wet = satShape(x, mode, drive, bias);
    const y = x * (1 - mix) + wet * mix;
    d += `${i ? "L" : "M"} ${((i / 100) * W).toFixed(1)} ${(H / 2 - y * (H / 2 - 12)).toFixed(1)} `;
  }
  return (
    <GraphFrame height={140}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height="100%">
        <Grid w={W} h={H} />
        <line x1={0} y1={H - 12} x2={W} y2={12} stroke="rgba(255,255,255,0.18)" strokeDasharray="4 4" />
        <path d={d} stroke={accent} strokeWidth={2.2} fill="none" />
      </svg>
    </GraphFrame>
  );
}

function TailViz({ decay, damping, pre, mix, accent, taps }: { decay: number; damping: number; pre: number; mix: number; accent: string; taps?: { timeMs: number; fb: number } }) {
  const W = 300;
  const H = 110;
  const bars: React.ReactNode[] = [];
  if (taps) {
    const span = 2000;
    let lvl = 1;
    let t = taps.timeMs;
    bars.push(<rect key="d" x={2} y={10} width={5} height={H - 20} rx={2} fill="rgba(255,255,255,0.5)" />);
    for (let i = 0; i < 14 && t < span && lvl > 0.03; i++) {
      const x = (t / span) * W;
      const h = (H - 20) * lvl * Math.max(0.15, mix);
      bars.push(<rect key={i} x={x} y={H - 10 - h} width={5} height={h} rx={2} fill={accent} opacity={0.9} />);
      lvl *= taps.fb;
      t += taps.timeMs;
    }
  } else {
    const n = 60;
    const preX = (pre / 250) * W * 0.25;
    for (let i = 0; i < n; i++) {
      const x = preX + (i / n) * (W - preX);
      const env = Math.exp(-(i / n) * (6 - decay * 5));
      const h = (H - 20) * env * (0.55 + 0.45 * Math.sin(i * 2.3) ** 2) * Math.max(0.2, mix);
      bars.push(<rect key={i} x={x} y={H - 10 - h} width={2.6} height={h} rx={1} fill={accent} opacity={0.35 + 0.65 * (1 - damping * (i / n))} />);
    }
  }
  return (
    <GraphFrame height={110}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height="100%">
        <Grid w={W} h={H} rows={3} />
        {bars}
      </svg>
    </GraphFrame>
  );
}

function GateViz({ thresh, floor, accent }: { thresh: number; floor: number; accent: string }) {
  const W = 300;
  const H = 120;
  const tY = 18 + (1 - thresh) * 0.0 + thresh * (H - 40);
  const pts: string[] = [];
  const open: string[] = [];
  for (let i = 0; i <= 80; i++) {
    const x = (i / 80) * W;
    const env = 0.25 + 0.75 * Math.abs(Math.sin(i * 0.31) * Math.sin(i * 0.07 + 1));
    const y = H - 10 - env * (H - 30);
    pts.push(`${i ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)}`);
    const isOpen = y < tY;
    const gy = isOpen ? 22 : 22 + (H - 40) * (0.35 + floor * 0.65);
    open.push(`${i ? "L" : "M"} ${x.toFixed(1)} ${gy.toFixed(1)}`);
  }
  return (
    <GraphFrame height={120}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height="100%">
        <Grid w={W} h={H} rows={3} />
        <path d={`${pts.join(" ")} L ${W} ${H} L 0 ${H} Z`} fill="rgba(255,255,255,0.08)" />
        <path d={pts.join(" ")} stroke="rgba(255,255,255,0.3)" strokeWidth={1} fill="none" />
        <line x1={0} y1={tY} x2={W} y2={tY} stroke="#fff" strokeWidth={1.5} />
        <path d={open.join(" ")} stroke={accent} strokeWidth={2.2} fill="none" />
      </svg>
    </GraphFrame>
  );
}

/* ------------------------------------------------------------------ */
/* Simple effects: param tables                                        */
/* ------------------------------------------------------------------ */

type P = { key: string; label: string; min: number; max: number; step?: number; def: number; log?: boolean; fmt?: (n: number) => string; size?: "sm" | "md" | "lg"; main?: string; minOn?: number; auto?: (fx: FxValues) => number; toggle?: [number, string][] };

const ms = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)}ms`;
const hz = (n: number) => `${fmtHz(n)}Hz`;
const db1 = (n: number) => `${n.toFixed(1)}dB`;
const nv = (fx: FxValues, k: string) => num(fx[k]);

/** Each simple effect: its main amount first, then the detailed knobs (0 = automatic, shown as the effective value). */
const SIMPLE: Record<string, { blurb: string; params: P[] }> = {
  hpf: { blurb: "Removes rumble and low mud below the cutoff. 24 dB is steeper; Reso adds a bump at the cutoff.", params: [
    { key: "highPassHz", label: "Freq", min: 20, max: 400, step: 1, def: 80, log: true, fmt: hz, size: "lg" },
    { key: "hpfQ", label: "Reso", min: 0.3, max: 6, step: 0.01, def: 0.707, log: true, fmt: (n) => n.toFixed(2), main: "highPassHz", minOn: 80, auto: () => 0.707 },
    { key: "hpfSlope", label: "Slope", min: 12, max: 24, step: 12, def: 12, main: "highPassHz", minOn: 80, toggle: [[12, "12 dB"], [24, "24 dB"]] },
  ] },
  lpf: { blurb: "Rolls off harsh top end above the cutoff.", params: [
    { key: "lowPassHz", label: "Freq", min: 2000, max: 18000, step: 10, def: 12000, log: true, fmt: hz, size: "lg" },
    { key: "lpfQ", label: "Reso", min: 0.3, max: 6, step: 0.01, def: 0.707, log: true, fmt: (n) => n.toFixed(2), main: "lowPassHz", minOn: 12000, auto: () => 0.707 },
    { key: "lpfSlope", label: "Slope", min: 12, max: 24, step: 12, def: 12, main: "lowPassHz", minOn: 12000, toggle: [[12, "12 dB"], [24, "24 dB"]] },
  ] },
  air: { blurb: "A high shelf for breath and sparkle.", params: [
    { key: "air", label: "Air", min: 0, max: 1, def: 0.3, fmt: (n) => `+${(n * 5.5).toFixed(1)}dB`, size: "lg" },
    { key: "airFreqHz", label: "Freq", min: 5000, max: 16000, step: 10, def: 10000, log: true, fmt: hz, main: "air", minOn: 0.3, auto: () => 10000 },
  ] },
  deess: { blurb: "Turns down sharp S and T sounds only when they cross the threshold.", params: [
    { key: "deEss", label: "Amount", min: 0, max: 1, def: 0.35, fmt: (n) => `${(1 + n * 19).toFixed(1)}:1`, size: "lg" },
    { key: "deEssFreqHz", label: "Freq", min: 3000, max: 12000, step: 10, def: 6500, log: true, fmt: hz, main: "deEss", minOn: 0.35, auto: () => 6500 },
    { key: "deEssThreshDb", label: "Thresh", min: -60, max: -1, step: 0.5, def: -24, fmt: (n) => `${Math.round(n)}dB`, main: "deEss", minOn: 0.35, auto: (fx) => -18 - clamp(nv(fx, "deEss"), 0, 1) * 18 },
  ] },
  denoise: { blurb: "Reduces steady background noise between and under phrases.", params: [{ key: "noiseReduce", label: "Amount", min: 0, max: 1, def: 0.35, fmt: pct, size: "lg" }] },
  limiter: { blurb: "Pushes the track into a ceiling it can never go over.", params: [
    { key: "limiter", label: "Amount", min: 0, max: 1, def: 0.4, fmt: pct, size: "lg" },
    { key: "limInputDb", label: "Input", min: 0, max: 18, step: 0.5, def: 0, fmt: (n) => `+${n.toFixed(1)}dB`, main: "limiter", minOn: 0.4 },
    { key: "limCeilingDb", label: "Ceiling", min: -24, max: -0.1, step: 0.1, def: -1, fmt: db1, main: "limiter", minOn: 0.4, auto: (fx) => -1.2 - (1 - clamp(nv(fx, "limiter"), 0, 1)) * 2 },
    { key: "limReleaseMs", label: "Release", min: 5, max: 1000, step: 1, def: 80, log: true, fmt: ms, main: "limiter", minOn: 0.4, auto: () => 80 },
  ] },
  chorus: { blurb: "A modulated copy for shimmer and movement.", params: [
    { key: "chorus", label: "Mix", min: 0, max: 1, def: 0.3, fmt: pct, size: "lg" },
    { key: "chorusRateHz", label: "Rate", min: 0.05, max: 8, step: 0.01, def: 0.85, log: true, fmt: (n) => `${n.toFixed(2)}Hz`, main: "chorus", minOn: 0.3, auto: () => 0.85 },
    { key: "chorusDepthMs", label: "Depth", min: 0.2, max: 10, step: 0.1, def: 3.5, fmt: ms, main: "chorus", minOn: 0.3, auto: () => 3.5 },
  ] },
  doubler: { blurb: "Two delayed copies panned left and right for a thicker vocal.", params: [
    { key: "doubler", label: "Mix", min: 0, max: 1, def: 0.35, fmt: pct, size: "lg" },
    { key: "doublerSpreadMs", label: "Spread", min: 4, max: 45, step: 0.5, def: 18, fmt: ms, main: "doubler", minOn: 0.35, auto: () => 18 },
    { key: "doublerWidth", label: "Width", min: 0.01, max: 1, def: 0.7, fmt: pct, main: "doubler", minOn: 0.35, auto: () => 0.7 },
  ] },
  width: { blurb: "Mid/side width for stereo parts; Spread adds a short Haas delay so mono vocals widen too.", params: [
    { key: "width", label: "Width", min: 0, max: 1, def: 0.3, fmt: (n) => `${Math.round(100 + n * 150)}%`, size: "lg" },
    { key: "widthHaasMs", label: "Spread", min: 0, max: 30, step: 0.5, def: 0, fmt: (n) => (n < 0.1 ? "Off" : ms(n)) },
  ] },
  cleanup: { blurb: "Turns down breaths, hiss and room noise in the gaps between phrases. Your timing is not changed.", params: [{ key: "phraseCleanup", label: "Tighten", min: 0, max: 1, def: 0.4, fmt: pct, size: "lg" }] },
  telephone: { blurb: "Band-limits the track for a phone or radio sound.", params: [
    { key: "telephone", label: "Amount", min: 0, max: 1, def: 0.6, fmt: pct, size: "lg" },
    { key: "telLowHz", label: "Low", min: 150, max: 2000, step: 1, def: 670, log: true, fmt: hz, main: "telephone", minOn: 0.6, auto: (fx) => 400 + clamp(nv(fx, "telephone"), 0, 1) * 450 },
    { key: "telHighHz", label: "High", min: 1000, max: 8000, step: 10, def: 3900, log: true, fmt: hz, main: "telephone", minOn: 0.6, auto: (fx) => 2500 + (1 - clamp(nv(fx, "telephone"), 0, 1)) * 3500 },
  ] },
  slap: { blurb: "A short echo for an old-school slap; Feedback adds repeats.", params: [
    { key: "slapDelay", label: "Mix", min: 0, max: 1, def: 0.3, fmt: pct, size: "lg" },
    { key: "slapTimeMs", label: "Time", min: 30, max: 250, step: 1, def: 75, fmt: ms, main: "slapDelay", minOn: 0.3, auto: () => 75 },
    { key: "slapFeedback", label: "Feedback", min: 0, max: 0.7, def: 0, fmt: pct, main: "slapDelay", minOn: 0.3 },
  ] },
  plate: { blurb: "A dense, bright plate-style space.", params: [
    { key: "plateReverb", label: "Mix", min: 0, max: 1, def: 0.3, fmt: pct, size: "lg" },
    { key: "plateDecay", label: "Decay", min: 0.01, max: 1, def: 0.5, fmt: pct, main: "plateReverb", minOn: 0.3, auto: () => 0.5 },
    { key: "plateDamping", label: "Damping", min: 0.01, max: 1, def: 0.3, fmt: pct, main: "plateReverb", minOn: 0.3, auto: () => 0.3 },
    { key: "platePreDelayMs", label: "Pre", min: 0, max: 120, step: 1, def: 0, fmt: ms, main: "plateReverb", minOn: 0.3 },
  ] },
};

/** Keys owned by each effect (used by Reset). */
const OWNED: Record<string, FxValues> = {
  compress: { compress: 0.45, compThreshDb: 0, compRatio: 0, compKneeDb: 0, compAttackMs: 0, compReleaseMs: 0, compMakeupDb: 0 },
  eq: { eqLowDb: 0, eqMidDb: 0, eqHighDb: 0, eqLowFreq: 0, eqMidFreq: 0, eqMidQ: 0, eqHighFreq: 0 },
  reverb: { reverb: 0.3, revDecay: 0, revDamping: 0, revPreDelayMs: 0, revLowCutHz: 0, revHighCutHz: 0 },
  delay: { delay: 0.25, delayTimeMs: 0, delayFeedback: 0 },
  gate: { gate: 0.3, gateThreshDb: 0, gateRangeDb: 0, gateAttackMs: 0, gateHoldMs: 0, gateReleaseMs: 0 },
  sat: { saturation: 0.3, satMode: 0, satTilt: 0, satBias: 0, satMix: 1, satCutoff: 0.5, satOut: 0.7 },
};

/* ------------------------------------------------------------------ */
/* Editor                                                              */
/* ------------------------------------------------------------------ */

export default function EffectEditor(props: EffectEditorProps) {
  const { id, label, accent, fx, setKey, applyPatch, presets, capability, bpm, onRemove, onClose, fallback } = props;
  const v = (k: string, d = 0) => num(fx[k], d);

  // Which preset (if any) matches the current values
  const presetIndex = useMemo(() => {
    return presets.findIndex((p) => Object.entries(p.fx).every(([k, val]) => Math.abs(num(fx[k]) - num(val)) < 0.005));
  }, [presets, fx]);
  const stepPreset = (dir: 1 | -1) => {
    if (!presets.length) return;
    const next = presetIndex < 0 ? (dir === 1 ? 0 : presets.length - 1) : (presetIndex + dir + presets.length) % presets.length;
    applyPatch({ ...presets[next].fx });
  };
  const presetName = presetIndex >= 0 ? presets[presetIndex].label : "Custom";

  // Engage the effect's main amount when a detailed knob is touched while it's off
  const engage = useCallback(
    (main: string, minOn: number, k: string, n: number, commit: boolean) => {
      if (num(fx[main]) < 0.02) setKey(main, minOn, false);
      setKey(k, n, commit);
    },
    [fx, setKey]
  );

  const [band, setBand] = useState(1);
  const [delayMode, setDelayMode] = useState<"time" | "tempo">("time");
  useEffect(() => setBand(1), [id]);

  const K = (p: Omit<KnobProps, "accent" | "onVal"> & { k: string; main?: string; minOn?: number }) => (
    <FxKnob
      {...p}
      accent={accent}
      onVal={(n, commit) => (p.main ? engage(p.main, p.minOn ?? 0.5, p.k, n, commit) : setKey(p.k, n, commit))}
    />
  );

  let body: React.ReactNode = null;

  if (id === "compress") {
    const c = v("compress");
    const thresh = v("compThreshDb") < 0 ? v("compThreshDb") : -12 - c * 28;
    const ratio = v("compRatio") >= 1 ? v("compRatio") : 1 + c * 10;
    const knee = v("compKneeDb") > 0 ? v("compKneeDb") : 10;
    const atk = v("compAttackMs") > 0 ? v("compAttackMs") : 12;
    const rel = v("compReleaseMs") > 0 ? v("compReleaseMs") : 180;
    const mk = v("compMakeupDb");
    body = (
      <div className="ap-fx-split">
        <CompCurve thresh={thresh} ratio={ratio} knee={knee} makeup={mk} accent={accent} onThresh={(db, commit) => engage("compress", 0.5, "compThreshDb", Math.min(-0.5, db), commit)} />
        <div className="ap-fx-knobs3">
          {K({ k: "compThreshDb", main: "compress", label: "Thresh", value: thresh, min: -60, max: -0.5, step: 0.5, def: -24, showValue: true, format: (n) => `${Math.round(n)}dB` })}
          {K({ k: "compRatio", main: "compress", label: "Ratio", value: ratio, min: 1, max: 20, step: 0.1, def: 4, format: (n) => `${n.toFixed(1)}:1` })}
          {K({ k: "compKneeDb", main: "compress", label: "Knee", value: knee, min: 0.5, max: 30, step: 0.5, def: 10, format: (n) => `${n.toFixed(1)}dB` })}
          {K({ k: "compAttackMs", main: "compress", label: "Atk", value: atk, min: 0.5, max: 150, step: 0.5, def: 12, log: true, format: (n) => `${n < 10 ? n.toFixed(1) : Math.round(n)}ms` })}
          {K({ k: "compReleaseMs", main: "compress", label: "Rel", value: rel, min: 20, max: 1000, step: 5, def: 180, log: true, format: (n) => `${Math.round(n)}ms` })}
          {K({ k: "compMakeupDb", main: "compress", label: "Gain", value: mk, min: 0, max: 18, step: 0.5, def: 0, format: (n) => `+${n.toFixed(1)}dB` })}
        </div>
      </div>
    );
  } else if (id === "eq") {
    const bands: Band[] = [
      { type: "lowshelf", f: v("eqLowFreq") > 0 ? v("eqLowFreq") : 200, q: 0.7, g: v("eqLowDb") },
      { type: "peaking", f: v("eqMidFreq") > 0 ? v("eqMidFreq") : 1200, q: v("eqMidQ") > 0 ? v("eqMidQ") : 0.9, g: v("eqMidDb") },
      { type: "highshelf", f: v("eqHighFreq") > 0 ? v("eqHighFreq") : 5000, q: 0.7, g: v("eqHighDb") },
    ];
    const hp = v("highPassHz");
    const lp = v("lowPassHz");
    const display: Band[] = [...bands];
    if (hp > 20) display.push({ type: "highpass", f: hp, q: 0.7, g: 0 });
    if (lp > 500) display.push({ type: "lowpass", f: lp, q: 0.7, g: 0 });
    const fKeys = ["eqLowFreq", "eqMidFreq", "eqHighFreq"];
    const gKeys = ["eqLowDb", "eqMidDb", "eqHighDb"];
    const fRange: [number, number][] = [[30, 800], [150, 8000], [1500, 16000]];
    const names = ["Low shelf", "Mid bell", "High shelf"];
    const b = bands[band];
    body = (
      <div className="ap-fx-split">
        <EqResponse
          bands={display}
          selected={band}
          accent={accent}
          onSelect={setBand}
          onDrag={(i, f, g, commit) => {
            setKey(fKeys[i], Math.round(clamp(f, fRange[i][0], fRange[i][1])), false);
            setKey(gKeys[i], Math.round(g * 2) / 2, commit);
          }}
        />
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 4, padding: 3, borderRadius: 10, background: WELL }}>
            {names.map((n, i) => (
              <button key={n} type="button" onClick={() => setBand(i)} style={{ flex: 1, padding: "7px 4px", borderRadius: 8, border: "none", background: band === i ? `${accent}` : "transparent", color: band === i ? "#111" : MUTED, fontSize: 11.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
                {i + 1} · {n.split(" ")[0]}
              </button>
            ))}
          </div>
          <div className="ap-fx-knobs3">
            {K({ k: fKeys[band], label: "Freq", value: b.f, min: fRange[band][0], max: fRange[band][1], step: 1, def: [200, 1200, 5000][band], log: true, showValue: true, format: (n) => `${fmtHz(n)}Hz` })}
            {band === 1
              ? K({ k: "eqMidQ", label: "Q", value: b.q, min: 0.2, max: 8, step: 0.05, def: 0.9, log: true, format: (n) => n.toFixed(2) })
              : <div style={{ width: 58 }} />}
            {K({ k: gKeys[band], label: "Gain", value: b.g, min: -12, max: 12, step: 0.5, def: 0, format: fmtDb })}
          </div>
          <div style={{ display: "flex", justifyContent: "space-around" }}>
            {K({ k: "highPassHz", label: "Low cut", value: hp > 20 ? hp : 20, min: 20, max: 400, step: 1, def: 20, log: true, size: "sm", format: (n) => (n <= 21 ? "Off" : `${fmtHz(n)}Hz`) })}
            {K({ k: "lowPassHz", label: "High cut", value: lp > 500 ? lp : 18000, min: 2000, max: 18000, step: 10, def: 18000, log: true, size: "sm", format: (n) => (n >= 17990 ? "Off" : `${fmtHz(n)}Hz`) })}
            {K({ k: "air", label: "Air", value: v("air"), min: 0, max: 1, def: 0, size: "sm", format: (n) => `+${(n * 5.5).toFixed(1)}dB` })}
          </div>
        </div>
      </div>
    );
  } else if (id === "reverb") {
    const decay = v("revDecay") > 0 ? v("revDecay") : 0.35;
    const damp = v("revDamping");
    const pre = v("revPreDelayMs");
    const mix = v("reverb");
    body = (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <TailViz decay={decay} damping={damp} pre={pre} mix={mix} accent={accent} />
        <div className="ap-fx-rack">
          <div className="ap-fx-col">
            {K({ k: "revLowCutHz", main: "reverb", minOn: 0.25, label: "Low Cut", value: v("revLowCutHz") > 0 ? v("revLowCutHz") : 120, min: 20, max: 1000, step: 1, def: 120, log: true, size: "sm", format: (n) => `${fmtHz(n)}Hz` })}
            {K({ k: "revHighCutHz", main: "reverb", minOn: 0.25, label: "High Cut", value: v("revHighCutHz") > 0 ? v("revHighCutHz") : 9000, min: 1500, max: 18000, step: 10, def: 9000, log: true, size: "sm", format: (n) => `${fmtHz(n)}Hz` })}
          </div>
          {K({ k: "revDecay", main: "reverb", minOn: 0.25, label: "Decay", value: decay, min: 0.02, max: 1, def: 0.35, size: "lg", showValue: true, format: (n) => `${(0.3 + n * 5.7).toFixed(1)}` })}
          {K({ k: "revDamping", main: "reverb", minOn: 0.25, label: "Damping", value: damp, min: 0, max: 1, def: 0, size: "lg", format: pct })}
          {K({ k: "reverb", label: "Mix", value: mix, min: 0, max: 1, def: 0.3, size: "lg", format: pct })}
          <div className="ap-fx-col">
            {K({ k: "revPreDelayMs", main: "reverb", minOn: 0.25, label: "Pre", value: pre, min: 0, max: 250, step: 1, def: 0, size: "sm", format: (n) => `${Math.round(n)}ms` })}
          </div>
        </div>
      </div>
    );
  } else if (id === "delay") {
    const timeMs = v("delayTimeMs") > 0 ? v("delayTimeMs") : 280;
    const fb = v("delayFeedback") > 0 ? v("delayFeedback") : 0.2;
    const mix = v("delay");
    const beatMs = bpm && bpm > 30 ? 60000 / bpm : 0;
    const notes = [
      { l: "1/16", m: 0.25 }, { l: "1/8", m: 0.5 }, { l: "1/8 D", m: 0.75 }, { l: "1/4", m: 1 }, { l: "1/4 D", m: 1.5 }, { l: "1/2", m: 2 },
    ];
    body = (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", gap: 4, padding: 3, borderRadius: 10, background: WELL, alignSelf: "flex-start" }}>
          {(["time", "tempo"] as const).map((m) => (
            <button key={m} type="button" disabled={m === "tempo" && !beatMs} onClick={() => setDelayMode(m)} style={{ padding: "6px 14px", borderRadius: 8, border: "none", background: delayMode === m ? accent : "transparent", color: delayMode === m ? "#111" : MUTED, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", opacity: m === "tempo" && !beatMs ? 0.4 : 1, textTransform: "capitalize" }}>
              {m}
            </button>
          ))}
        </div>
        <TailViz decay={0} damping={0} pre={0} mix={mix} accent={accent} taps={{ timeMs, fb }} />
        {delayMode === "tempo" && beatMs ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {notes.map((n) => {
              const ms = Math.round(beatMs * n.m);
              const on = Math.abs(ms - timeMs) < 2;
              return (
                <button key={n.l} type="button" onClick={() => engage("delay", 0.25, "delayTimeMs", clamp(ms, 20, 1200), true)} style={{ padding: "6px 11px", borderRadius: 999, border: `1px solid ${on ? accent : "rgba(255,255,255,0.1)"}`, background: on ? `${accent}26` : "transparent", color: on ? accent : TEXT, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
                  {n.l}
                </button>
              );
            })}
          </div>
        ) : null}
        <div className="ap-fx-rack">
          {K({ k: "delayTimeMs", main: "delay", minOn: 0.25, label: "Time", value: timeMs, min: 20, max: 1200, step: 1, def: 280, log: true, size: "lg", showValue: true, format: (n) => `${Math.round(n)}ms` })}
          {K({ k: "delayFeedback", main: "delay", minOn: 0.25, label: "Feedback", value: fb, min: 0.01, max: 0.9, def: 0.2, size: "lg", format: pct })}
          {K({ k: "delay", label: "Mix", value: mix, min: 0, max: 1, def: 0.25, size: "lg", format: pct })}
        </div>
      </div>
    );
  } else if (id === "gate") {
    const g = clamp(v("gate"), 0, 1);
    const thDb = v("gateThreshDb") < 0 ? v("gateThreshDb") : -52 + g * 34;
    const rangeDb = v("gateRangeDb") < 0 ? v("gateRangeDb") : 20 * Math.log10(Math.max(0.008, 0.14 * (1 - g)));
    body = (
      <div className="ap-fx-split">
        <GateViz thresh={clamp((thDb + 60) / 55, 0, 1)} floor={clamp(1 + rangeDb / 60, 0, 1)} accent={accent} />
        <div className="ap-fx-knobs3">
          {K({ k: "gateThreshDb", main: "gate", minOn: 0.3, label: "Thresh", value: clamp(thDb, -90, -5), min: -90, max: -5, step: 0.5, def: -42, showValue: true, format: (n) => `${Math.round(n)}dB` })}
          {K({ k: "gateRangeDb", main: "gate", minOn: 0.3, label: "Range", value: clamp(rangeDb, -90, -1), min: -90, max: -1, step: 0.5, def: -20, format: (n) => `${Math.round(n)}dB` })}
          {K({ k: "gate", label: "Amount", value: g, min: 0, max: 1, def: 0.3, format: pct })}
          {K({ k: "gateAttackMs", main: "gate", minOn: 0.3, label: "Attack", value: v("gateAttackMs") > 0 ? v("gateAttackMs") : 2, min: 0.1, max: 100, step: 0.1, def: 2, log: true, format: ms })}
          {K({ k: "gateHoldMs", main: "gate", minOn: 0.3, label: "Hold", value: v("gateHoldMs") > 0 ? v("gateHoldMs") : 40, min: 1, max: 1000, step: 1, def: 40, log: true, format: ms })}
          {K({ k: "gateReleaseMs", main: "gate", minOn: 0.3, label: "Release", value: v("gateReleaseMs") > 0 ? v("gateReleaseMs") : 120, min: 5, max: 2000, step: 1, def: 120, log: true, format: ms })}
        </div>
      </div>
    );
  } else if (id === "sat") {
    const mode = Math.round(v("satMode"));
    const drive = v("saturation");
    const modes = ["Soft", "Hard", "Fold", "Asym", "Sine", "Crush"];
    const mix = v("satMix") > 0.001 ? v("satMix") : 1;
    body = (
      <div className="ap-fx-split">
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <DistCurve mode={mode} drive={drive} bias={v("satBias")} mix={mix} accent={accent} />
          <div style={{ display: "flex", gap: 4, padding: 3, borderRadius: 10, background: WELL }}>
            {modes.map((m, i) => (
              <button key={m} type="button" onClick={() => { if (drive < 0.02) setKey("saturation", 0.3, false); setKey("satMode", i, true); }} style={{ flex: 1, padding: "6px 2px", borderRadius: 7, border: "none", background: mode === i ? accent : "transparent", color: mode === i ? "#fff" : MUTED, fontSize: 11.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
                {m}
              </button>
            ))}
          </div>
        </div>
        <div className="ap-fx-knobs3">
          {K({ k: "saturation", label: "Drive", value: drive, min: 0, max: 1, def: 0.3, showValue: true, format: (n) => `${Math.round(n * 12)}dB` })}
          {K({ k: "satTilt", main: "saturation", minOn: 0.3, label: "Tilt", value: v("satTilt"), min: -1, max: 1, def: 0, format: (n) => n.toFixed(2) })}
          {K({ k: "satBias", main: "saturation", minOn: 0.3, label: "Bias", value: v("satBias"), min: -1, max: 1, def: 0, format: (n) => n.toFixed(2) })}
          {K({ k: "satCutoff", main: "saturation", minOn: 0.3, label: "Cutoff", value: v("satCutoff"), min: 0, max: 1, def: 0.5, format: pct })}
          {K({ k: "satMix", main: "saturation", minOn: 0.3, label: "Mix", value: mix, min: 0, max: 1, def: 1, format: pct })}
          {K({ k: "satOut", main: "saturation", minOn: 0.3, label: "Out", value: v("satOut") > 0.001 ? v("satOut") : 0.7, min: 0, max: 1.5, def: 0.7, format: (n) => `${(20 * Math.log10(Math.max(0.01, n / 0.7))).toFixed(1)}dB` })}
        </div>
      </div>
    );
  } else if (SIMPLE[id]) {
    const s = SIMPLE[id];
    body = (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "6px 0 2px" }}>
        <div style={{ display: "flex", gap: 18, justifyContent: "center", flexWrap: "wrap", alignItems: "center" }}>
          {s.params.map((p, i) => {
            const raw = v(p.key, 0);
            const value = p.auto && (raw === 0 || (p.key.endsWith("Db") && raw >= 0)) ? p.auto(fx) : raw;
            if (p.toggle) {
              const cur = raw >= 24 ? 24 : 12;
              return (
                <div key={p.key} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                  <div style={{ display: "flex", gap: 4, padding: 3, borderRadius: 10, background: WELL }}>
                    {p.toggle.map(([val, lab]) => (
                      <button key={val} type="button" aria-pressed={cur === val} onClick={() => (p.main ? engage(p.main, p.minOn ?? 0.5, p.key, val, true) : setKey(p.key, val, true))} style={{ padding: "6px 10px", borderRadius: 8, border: "none", background: cur === val ? accent : "transparent", color: cur === val ? "#111" : MUTED, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
                        {lab}
                      </button>
                    ))}
                  </div>
                  <span style={{ fontSize: 11, color: MUTED }}>{p.label}</span>
                </div>
              );
            }
            return <React.Fragment key={p.key}>{K({ k: p.key, main: p.main, minOn: p.minOn, label: p.label, value: clamp(value, p.min, p.max), min: p.min, max: p.max, step: p.step, def: p.def, log: p.log, size: p.size ?? (i === 0 ? "lg" : "md"), showValue: true, format: p.fmt })}</React.Fragment>;
          })}
        </div>
        <p style={{ margin: 0, fontSize: 12, color: MUTED, textAlign: "center", maxWidth: 320, lineHeight: 1.45 }}>{s.blurb}</p>
      </div>
    );
  } else {
    body = fallback ?? null;
  }

  const badge =
    capability === "produce_only"
      ? { t: "Applies on Produce", c: "#A78BFA" }
      : capability === "approximate"
        ? { t: "Live preview · final on Produce", c: "#FBBF24" }
        : { t: "Live", c: "#34D399" };

  const resetPatch = OWNED[id] || (SIMPLE[id] ? Object.fromEntries(SIMPLE[id].params.map((p, i) => [p.key, i === 0 ? p.def : 0])) : null);

  return (
    <div style={{ background: PANEL, borderRadius: 18, border: "1px solid rgba(255,255,255,0.08)", overflow: "hidden" }}>
      <style>{`
        .ap-fx-split { display: grid; grid-template-columns: 1fr; gap: 14px; }
        .ap-fx-knobs3 { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 12px 6px; justify-items: center; align-content: center; }
        .ap-fx-rack { display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap; }
        .ap-fx-col { display: flex; flex-direction: column; gap: 14px; }
        @media (min-width: 640px) { .ap-fx-split { grid-template-columns: 1.15fr 1fr; align-items: center; } }
      `}</style>
      <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 8, padding: "12px 12px 12px 14px", borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
          <span style={{ width: 9, height: 9, borderRadius: 999, background: accent, boxShadow: `0 0 10px ${accent}`, flexShrink: 0 }} />
          <span style={{ fontSize: 15, fontWeight: 700, color: TEXT, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <button type="button" aria-label="Previous preset" disabled={!presets.length} onClick={() => stepPreset(-1)} style={arrowBtn(!presets.length)}>‹</button>
          <span style={{ minWidth: 70, textAlign: "center", fontSize: 13, fontWeight: 650, color: TEXT }}>{presetName}</span>
          <button type="button" aria-label="Next preset" disabled={!presets.length} onClick={() => stepPreset(1)} style={arrowBtn(!presets.length)}>›</button>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
          <button type="button" onClick={onRemove} style={{ padding: "6px 10px", borderRadius: 9, border: "1px solid rgba(248,113,113,0.25)", background: "rgba(248,113,113,0.08)", color: "#F87171", fontSize: 12, fontWeight: 650, cursor: "pointer", fontFamily: "inherit" }}>
            Remove
          </button>
          <button type="button" aria-label="Close" onClick={onClose} style={{ width: 30, height: 30, borderRadius: 999, border: "none", background: "rgba(255,255,255,0.07)", color: TEXT, fontSize: 15, cursor: "pointer", display: "grid", placeItems: "center" }}>
            ×
          </button>
        </div>
      </div>
      <div style={{ padding: 14 }}>{body}</div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 14px 14px", gap: 8 }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: badge.c, fontWeight: 650 }}>
          <span style={{ width: 6, height: 6, borderRadius: 999, background: badge.c }} />
          {badge.t}
        </span>
        <span style={{ fontSize: 11, color: FAINT }}>Drag knobs up/down · double-tap to reset</span>
        {resetPatch ? (
          <button type="button" onClick={() => applyPatch(resetPatch)} style={{ border: "none", background: "transparent", color: MUTED, fontSize: 12, fontWeight: 650, cursor: "pointer", fontFamily: "inherit", padding: 0 }}>
            Reset
          </button>
        ) : <span />}
      </div>
    </div>
  );
}

function arrowBtn(disabled: boolean): React.CSSProperties {
  return { width: 26, height: 26, borderRadius: 8, border: "none", background: "transparent", color: disabled ? FAINT : MUTED, fontSize: 18, lineHeight: 1, cursor: disabled ? "default" : "pointer" };
}
