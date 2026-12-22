"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "@/lib/theme";
import type { ActivationChecklist } from "@/lib/activation/checklist";

const DISMISS_KEY = "ap.firstSongChecklist.dismissed.v1";

function IconCheck({ color }: { color: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M3 8.5l3.2 3.2L13 5" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Guided Beat → Record → Booth → Export checklist for a new artist's first song.
 * Step state comes from persisted server data; the remaining free-beat balance
 * comes from the same quota snapshot used in Studio.
 */
export function ActivationChecklistCard({ data }: { data: ActivationChecklist }) {
  const router = useRouter();
  const { colors: C } = useTheme();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    } catch {
      /* ignore unavailable storage */
    }
  }, []);

  function dismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore unavailable storage */
    }
  }

  if (dismissed || data.finished || !data.steps.length) return null;

  const pct = Math.round((data.completed / data.total) * 100);
  const quota = data.beatQuota;
  const showQuota = quota && !quota.isPaid;

  return (
    <section
      aria-label="First song checklist"
      style={{
        marginBottom: 20,
        padding: "16px 16px 14px",
        borderRadius: 20,
        border: `1px solid ${C.brassLine || C.border}`,
        background: `linear-gradient(135deg, ${C.brassSoft} 0%, ${C.surface} 62%)`,
        boxShadow: C.cardShadow,
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.08, textTransform: "uppercase", color: C.brass }}>
            Your first song
          </div>
          <div style={{ fontSize: 17, fontWeight: 700, color: C.text, marginTop: 3 }}>
            {data.completed === 0
              ? "Four steps from idea to master"
              : `${data.completed} of ${data.total} steps done`}
          </div>
          {data.activeProjectTitle && data.completed > 0 && (
            <div style={{ fontSize: 12, color: C.textMuted, marginTop: 2 }}>
              Continue with <strong style={{ color: C.text }}>{data.activeProjectTitle}</strong>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Hide first song checklist"
          title="Hide checklist"
          style={{
            border: "none",
            background: "transparent",
            color: C.textFaint,
            cursor: "pointer",
            fontSize: 18,
            lineHeight: 1,
            padding: "2px 4px",
            fontFamily: "inherit",
          }}
        >
          ×
        </button>
      </div>

      <div
        style={{
          marginTop: 12,
          height: 5,
          borderRadius: 999,
          background: C.border,
          overflow: "hidden",
        }}
        aria-hidden
      >
        <div
          style={{
            height: "100%",
            width: `${pct}%`,
            borderRadius: 999,
            background: C.brass,
            transition: "width 240ms ease",
          }}
        />
      </div>

      {showQuota && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
            marginTop: 10,
            fontSize: 12,
            color: C.textMuted,
          }}
        >
          <span>
            <strong style={{ color: C.text }}>{quota.remaining} of {quota.freeLimit}</strong> free beat{" "}
            {quota.freeLimit === 1 ? "generation" : "generations"} left
          </span>
          {quota.bonusBeats > 0 && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: "#1A1208",
                background: C.brass,
                borderRadius: 999,
                padding: "2px 7px",
              }}
            >
              +{quota.bonusBeats} bonus
            </span>
          )}
        </div>
      )}

      <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
        {data.steps.map((step, i) => {
          const next = data.steps.slice(i + 1).find((s) => !s.done);
          const isNext = !step.done && (!next || data.steps.findIndex((s) => !s.done) === i);
          return (
            <div
              key={step.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 10px",
                borderRadius: 12,
                border: `1px solid ${isNext ? C.brassLine : C.border}`,
                background: isNext ? C.brassSoft : C.inputFill,
              }}
            >
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 999,
                  flexShrink: 0,
                  display: "grid",
                  placeItems: "center",
                  background: step.done ? C.signal : isNext ? C.brass : C.border,
                  color: step.done ? "#071914" : "#1A1208",
                  fontSize: 11,
                  fontWeight: 750,
                }}
                aria-hidden
              >
                {step.done ? <IconCheck color="#071914" /> : i + 1}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 650, color: step.done ? C.textMuted : C.text }}>
                  {step.title}
                </div>
                <div style={{ fontSize: 11.5, color: C.textFaint, lineHeight: 1.3 }}>
                  {step.description}
                </div>
              </div>
              <button
                type="button"
                onClick={() => router.push(step.href)}
                style={{
                  flexShrink: 0,
                  padding: "6px 11px",
                  borderRadius: 999,
                  border: `1px solid ${isNext ? C.brass : C.border}`,
                  background: isNext ? C.brass : "transparent",
                  color: isNext ? "#1A1208" : C.text,
                  fontFamily: "inherit",
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {step.cta}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
