"use client";

/**
 * Per-song produce limit UI for Console.
 * - Shows "Produce 3 of 5" / "5 of 5 used, next produce costs N credits" near Produce.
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

function isProduceButtonText(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 40) return false;
  return /^produce\b/i.test(t) || /^produce again\b/i.test(t);
}

export function ProduceQuotaGuard({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [quota, setQuota] = useState<ProduceQuotaInfo | null>(null);
  const quotaRef = useRef<ProduceQuotaInfo | null>(null);
  const confirmedAtRef = useRef<number>(0);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/produce-quota`, { cache: "no-store" });
      if (!res.ok) return;
      const j = (await res.json()) as ProduceQuotaInfo;
      quotaRef.current = j;
      setQuota(j);
    } catch {
      /* ignore */
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 20000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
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
        // Within the free limit — refresh the counter shortly after the produce starts.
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
      window.setTimeout(() => void refresh(), 4000);
    }
    document.addEventListener("click", onClickCapture, true);
    return () => document.removeEventListener("click", onClickCapture, true);
  }, [projectId, refresh, router]);

  if (!quota) return null;
  const over = quota.requiresCredits;
  return (
    <div
      role="status"
      aria-live="polite"
      title={
        over
          ? `${quota.free} produces per song are included. Extra produces cost ${quota.extraCost} credits each. Balance: ${quota.balance}.`
          : `${quota.remainingFree} of ${quota.free} included produces left for this song.`
      }
      style={{
        position: "fixed",
        right: 12,
        bottom: "calc(12px + env(safe-area-inset-bottom, 0px))",
        zIndex: 2147482600,
        maxWidth: "min(92vw, 360px)",
        padding: "6px 12px",
        borderRadius: 999,
        border: `1px solid ${over ? "rgba(193,122,18,0.6)" : "rgba(255,255,255,0.12)"}`,
        background: "rgba(22,20,28,0.92)",
        color: over ? "#E9B35A" : "#C9C4D0",
        fontSize: 11.5,
        fontWeight: 650,
        fontFamily: "system-ui, sans-serif",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        pointerEvents: over && !quota.canAfford ? "auto" : "none",
        cursor: over && !quota.canAfford ? "pointer" : "default",
      }}
      onClick={over && !quota.canAfford ? () => router.push(BUY_CREDITS_HREF) : undefined}
    >
      {quota.label}
      {quota.latestVersionLabel ? ` · latest ${quota.latestVersionLabel}` : ""}
      {over && !quota.canAfford ? " · Buy credits" : ""}
    </div>
  );
}
