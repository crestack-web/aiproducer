"use client";

/**
 * Per-song produce limit UI for Console.
 * - No persistent badge: a small toast appears only when the artist taps Produce / Produce again,
 *   auto-hides after a few seconds and can be tapped away. It sits at the top so it never covers
 *   the zoom controls or the bottom of the timeline.
 * - Capture-phase click guard on Produce / Produce again buttons (ProducerView stays untouched):
 *   past the free limit it confirms the credit spend (sets a short-lived per-project confirm
 *   cookie the produce route accepts) or routes to buy credits when the balance is short.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export type ProduceQuotaInfo = {
  used: number;
  free: number;
  remainingFree: number;
  nextCost: number;
  extraCost: number;
  balance: number;
  requiresCredits: boolean;
  canAfford: boolean;
  nextVersion: number;
  nextVersionLabel: string;
  latestVersionLabel: string | null;
  label: string;
  title?: string;
  unlocked?: boolean;
};

export const BUY_CREDITS_HREF = "/app?tab=profile&credits=1";

const TOAST_MS = 3500;

function isProduceButtonText(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 40) return false;
  return /^produce\b/i.test(t) || /^produce again\b/i.test(t);
}

export function ProduceQuotaGuard({ projectId }: { projectId: string }) {
  const router = useRouter();
  const quotaRef = useRef<ProduceQuotaInfo | null>(null);
  const confirmedAtRef = useRef<number>(0);
  const hideTimerRef = useRef<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/produce-quota`, { cache: "no-store" });
      if (!res.ok) return;
      const j = (await res.json()) as ProduceQuotaInfo;
      quotaRef.current = j;
    } catch {
      /* ignore */
    }
  }, [projectId]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [refresh]);

  useEffect(() => {
    function onClickCapture(e: MouseEvent) {
      const target = e.target as Element | null;
      const btn = target && typeof target.closest === "function" ? target.closest("button") : null;
      if (!btn || btn.disabled) return;
      if (!isProduceButtonText(btn.textContent || "")) return;
      const q = quotaRef.current;
      if (!q || !q.requiresCredits) {
        if (q) {
          const left = Math.max(0, q.remainingFree - 1);
          showToast(
            `Producing ${q.nextVersionLabel} · ${left} free produce${left === 1 ? "" : "s"} left for this song`
          );
        }
        window.setTimeout(() => void refresh(), 4000);
        return;
      }
      if (Date.now() - confirmedAtRef.current < 60000) return;
      if (!q.canAfford) {
        e.preventDefault();
        e.stopPropagation();
        const go = window.confirm(
          `You've used all ${q.free} included produces for this song. Another produce costs ${q.extraCost} credits and your balance is ${q.balance}. Buy credits now?`
        );
        if (go) router.push(BUY_CREDITS_HREF);
        return;
      }
      const ok = window.confirm(
        `You've used all ${q.free} included produces for this song. Produce ${q.nextVersionLabel} for ${q.extraCost} credits? (Balance: ${q.balance})`
      );
      if (!ok) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      confirmedAtRef.current = Date.now();
      // Short-lived per-project confirmation the produce route checks before charging credits.
      document.cookie = `ap_produce_confirm_${projectId}=1; path=/; max-age=120; samesite=lax`;
      showToast(`Producing ${q.nextVersionLabel} · ${q.extraCost} credits`);
      window.setTimeout(() => void refresh(), 4000);
    }
    document.addEventListener("click", onClickCapture, true);
    return () => document.removeEventListener("click", onClickCapture, true);
  }, [projectId, refresh, router, showToast]);

  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      onClick={() => setToast(null)}
      style={{
        position: "fixed",
        left: "50%",
        transform: "translateX(-50%)",
        top: "calc(10px + env(safe-area-inset-top, 0px))",
        zIndex: 2147482600,
        maxWidth: "min(88vw, 340px)",
        padding: "6px 12px",
        borderRadius: 999,
        border: "1px solid rgba(255,255,255,0.14)",
        background: "rgba(22,20,28,0.94)",
        color: "#E9E4F0",
        fontSize: 12,
        fontWeight: 600,
        fontFamily: "system-ui, sans-serif",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        boxShadow: "0 6px 20px rgba(0,0,0,0.35)",
        cursor: "pointer",
      }}
    >
      {toast}
    </div>
  );
}
