"use client";

/**
 * AP demonstrating Booth recording instructions — the Wave-style AP (gold softened
 * diamond, dot eyes, waveform mouth), drawn in SVG so it's crisp, themeable and free to load.
 * One small scene per instruction; motion is subtle and plays once / gently loops,
 * and switches off under prefers-reduced-motion (booth.css).
 */
import type { ReactElement, ReactNode } from "react";
import { PART_COACH, type CoachPartKind, type PartCoach } from "@/lib/booth/coach";

const GOLD = "#CD8921";
const GOLD_HI = "#F2B544";
const INK = "#111";

/** AP's face, centred on (x, y), drawn at scale s (1 = 100px wide). */
function ApFace({ x, y, s = 1, ghost = false, mouth = "wave", className }: {
  x: number; y: number; s?: number; ghost?: boolean; mouth?: "wave" | "open" | "smile"; className?: string;
}) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`} className={className} opacity={ghost ? 0.42 : 1}>
      <rect x={-36} y={-36} width={72} height={72} rx={26} transform="rotate(45)" fill={GOLD}
        stroke={ghost ? GOLD_HI : "none"} strokeWidth={ghost ? 2 : 0} strokeDasharray={ghost ? "5 4" : undefined} />
      <path d="M-24 -26 Q-14 -40 2 -44" stroke="#fff" strokeOpacity={0.4} strokeWidth={4} fill="none" strokeLinecap="round" />
      <ellipse cx={-13} cy={-6} rx={5.2} ry={6.4} fill={INK} />
      <ellipse cx={13} cy={-6} rx={5.2} ry={6.4} fill={INK} />
      {mouth === "open" ? (
        <ellipse cx={0} cy={14} rx={7} ry={6} fill={INK} className="apd-sing" />
      ) : mouth === "smile" ? (
        <path d="M-10 12 Q0 20 10 12" stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" />
      ) : (
        <path d="M-15 13 q3.75 -4.5 7.5 0 t7.5 0 t7.5 0 t7.5 0" stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" className="apd-mouth" />
      )}
    </g>
  );
}

function Mic({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <rect x={-7} y={-20} width={14} height={24} rx={7} fill="#2a2a30" stroke="#666" strokeWidth={1.5} />
      <path d="M-11 0 a11 11 0 0 0 22 0" stroke="#888" strokeWidth={2} fill="none" />
      <line x1={0} y1={11} x2={0} y2={22} stroke="#888" strokeWidth={2} />
    </g>
  );
}

function Note({ x, y, cls = "", s = 1 }: { x: number; y: number; cls?: string; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`} className={`apd-note ${cls}`}>
      <ellipse cx={0} cy={8} rx={5} ry={4} fill={GOLD_HI} transform="rotate(-20 0 8)" />
      <line x1={4.4} y1={7} x2={4.4} y2={-10} stroke={GOLD_HI} strokeWidth={2} />
      <path d="M4.4 -10 q7 2 8 8" stroke={GOLD_HI} strokeWidth={2} fill="none" />
    </g>
  );
}

function Label({ x, y, children, anchor = "middle" }: { x: number; y: number; children: ReactNode; anchor?: "start" | "middle" | "end" }) {
  return (
    <text x={x} y={y} textAnchor={anchor} fontSize={11} fontWeight={650} fill="rgba(255,255,255,0.72)"
      fontFamily="Inter, system-ui, sans-serif">{children}</text>
  );
}

function Scene({ title, children }: { title: string; children: ReactNode }) {
  return (
    <svg className="apd-scene" viewBox="0 0 280 150" role="img" aria-label={title}>
      <title>{title}</title>
      {children}
    </svg>
  );
}

/* ---------------- part scenes ---------------- */

function LeadScene() {
  return (
    <Scene title="AP sings the lead straight into the mic">
      <ApFace x={110} y={70} s={0.95} mouth="open" />
      <Mic x={178} y={74} />
      <Note x={206} y={36} cls="n1" />
      <Note x={226} y={56} cls="n2" s={0.8} />
      <Label x={140} y={140}>One voice, straight to the listener</Label>
    </Scene>
  );
}

function DoubleScene() {
  return (
    <Scene title="A see-through second AP sings the same line at the same pitch">
      <ApFace x={104} y={70} s={0.9} />
      <ApFace x={140} y={70} s={0.9} ghost className="apd-ghost-in" />
      <line x1={60} y1={124} x2={200} y2={124} stroke="rgba(255,255,255,.18)" strokeDasharray="4 4" />
      <Label x={226} y={74} anchor="start">same</Label>
      <Label x={226} y={88} anchor="start">pitch</Label>
      <Label x={140} y={142}>Same words, same timing, on top</Label>
    </Scene>
  );
}

function HarmonyScene() {
  return (
    <Scene title="A see-through second AP sings the same words a little higher">
      <ApFace x={104} y={82} s={0.85} />
      <ApFace x={152} y={56} s={0.85} ghost className="apd-ghost-up" />
      <path d="M200 92 L200 50" stroke={GOLD_HI} strokeWidth={2} markerEnd="url(#apd-arrow)" />
      <defs>
        <marker id="apd-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0 0 L10 5 L0 10 z" fill={GOLD_HI} />
        </marker>
      </defs>
      <Label x={210} y={74} anchor="start">higher</Label>
      <Label x={140} y={142}>Same words, a few notes higher</Label>
    </Scene>
  );
}

function AdlibScene() {
  const bars = [[20, 48], [92, 40], [168, 52]];
  return (
    <Scene title="AP drops short ad-libs into the gaps between your lines">
      {bars.map(([x, w], i) => (
        <rect key={i} x={x} y={18} width={w} height={14} rx={4} fill="rgba(255,255,255,.16)" />
      ))}
      <rect x={70} y={16} width={20} height={18} rx={4} fill="none" stroke={GOLD_HI} strokeDasharray="3 3" className="apd-pulse" />
      <rect x={134} y={16} width={32} height={18} rx={4} fill="none" stroke={GOLD_HI} strokeDasharray="3 3" className="apd-pulse d2" />
      <ApFace x={92} y={92} s={0.7} mouth="open" />
      <g className="apd-pop">
        <rect x={124} y={64} width={64} height={24} rx={12} fill={GOLD} />
        <text x={156} y={80} textAnchor="middle" fontSize={12} fontWeight={800} fill="#130D04" fontFamily="Inter, system-ui, sans-serif">yeah!</text>
      </g>
      <Label x={140} y={142}>Short shouts in the gaps, not over the words</Label>
    </Scene>
  );
}

function BackgroundScene() {
  return (
    <Scene title="Soft background voices behind AP">
      <ApFace x={78} y={64} s={0.55} ghost />
      <ApFace x={202} y={64} s={0.55} ghost />
      <ApFace x={140} y={76} s={0.85} mouth="smile" />
      <Label x={78} y={112}>ooh</Label>
      <Label x={202} y={112}>aah</Label>
      <Label x={140} y={142}>Soft and steady, behind the lead</Label>
    </Scene>
  );
}

/* ---------------- setup scenes ---------------- */

function HandWidthScene() {
  return (
    <Scene title="Hold the phone about a hand's width from your mouth">
      <ApFace x={84} y={72} s={0.85} mouth="open" />
      <g transform="translate(196 72) rotate(-90)">
        <rect x={-30} y={-15} width={60} height={30} rx={6} fill="#1d1d22" stroke="#777" strokeWidth={1.5} />
        <circle cx={26} cy={0} r={2.4} fill={GOLD_HI} />
      </g>
      <g className="apd-hand">
        <path d="M124 52 L124 92 M164 52 L164 92" stroke="rgba(255,255,255,.35)" strokeWidth={1.5} />
        <path d="M128 72 L160 72" stroke={GOLD_HI} strokeWidth={2} markerStart="url(#apd-a2)" markerEnd="url(#apd-a2)" />
      </g>
      <defs>
        <marker id="apd-a2" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill={GOLD_HI} />
        </marker>
      </defs>
      <Label x={144} y={46}>one hand</Label>
      <Label x={140} y={142}>Mic end towards you, about a hand away</Label>
    </Scene>
  );
}

function HeadphonesScene() {
  return (
    <Scene title="With headphones the mic only hears AP's voice">
      <path d="M92 66 a48 48 0 0 1 96 0" stroke="#555" strokeWidth={6} fill="none" />
      <rect x={82} y={60} width={16} height={28} rx={6} fill="#2a2a30" stroke="#777" />
      <rect x={182} y={60} width={16} height={28} rx={6} fill="#2a2a30" stroke="#777" />
      <ApFace x={140} y={78} s={0.8} mouth="open" />
      <Mic x={226} y={84} s={0.8} />
      <path d="M170 86 q12 -4 40 0" stroke={GOLD_HI} strokeWidth={2} fill="none" strokeDasharray="4 3" className="apd-flow" />
      <Label x={140} y={142}>Beat in your ears, only your voice in the mic</Label>
    </Scene>
  );
}

function SpeakerScene() {
  return (
    <Scene title="A speaker playing the beat leaks into the mic">
      <rect x={20} y={46} width={44} height={60} rx={8} fill="#1d1d22" stroke="#777" />
      <circle cx={42} cy={86} r={12} fill="none" stroke="#888" strokeWidth={2} />
      <circle cx={42} cy={62} r={5} fill="none" stroke="#888" strokeWidth={2} />
      <path d="M72 66 q10 10 0 20 M82 60 q16 16 0 32" stroke="#F07167" strokeWidth={2} fill="none" className="apd-leak" />
      <path d="M92 76 Q140 40 190 74" stroke="#F07167" strokeWidth={1.6} fill="none" strokeDasharray="4 4" className="apd-flow" />
      <Mic x={200} y={84} s={0.85} />
      <ApFace x={248} y={84} s={0.55} />
      <Label x={140} y={142}>The beat gets recorded too. Plug in headphones.</Label>
    </Scene>
  );
}

/* ---------------- public API ---------------- */

const PART_SCENES: Record<CoachPartKind, () => ReactElement> = {
  lead: LeadScene,
  double: DoubleScene,
  harmony: HarmonyScene,
  adlib: AdlibScene,
  background: BackgroundScene,
};

/** Which part a coach object describes (partCoach() returns PART_COACH entries). */
export function coachKind(coach: PartCoach | null | undefined): CoachPartKind {
  if (!coach) return "lead";
  const hit = (Object.keys(PART_COACH) as CoachPartKind[]).find((k) => PART_COACH[k] === coach || PART_COACH[k].what === coach.what);
  return hit || "lead";
}

/** AP demonstrating how to record the current part. */
export function ApPartDemo({ coach }: { coach: PartCoach | null | undefined }) {
  const Comp = PART_SCENES[coachKind(coach)];
  return (
    <figure className="apd">
      <Comp />
    </figure>
  );
}

/** AP demonstrating the setup tips: mic distance, and headphones vs speaker leak. */
export function ApSetupDemo({ tips }: { tips: string[] }) {
  const text = tips.join(" ").toLowerCase();
  const speakers = text.includes("doesn't leak") || text.includes("plug in headphones");
  return (
    <figure className="apd apd-pair">
      <HandWidthScene />
      {speakers ? <SpeakerScene /> : <HeadphonesScene />}
    </figure>
  );
}
