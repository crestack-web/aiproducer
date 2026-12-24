"use client";

import React, { useEffect, useState } from "react";
import { trackProductEvent } from "@/components/product-analytics";
import { trackTikTokEvent, trackTikTokOnce } from "@/components/tiktok-pixel";
import { createPortal } from "react-dom";
import {
  PLANS,
  planPriceLabel,
  formatUsd,
  type BillingInterval,
  type PlanId,
} from "@/lib/plans";
import { SONG_PATH_CREDITS } from "@/lib/credits/catalog";

type Props = {
  open: boolean;
  onClose: () => void;
  songTitle?: string | null;
  /** Called after successful unlock / checkout redirect handled */
  onUnlocked?: () => void;
  projectId?: string | null;
  /**
   * When false, hide the one-time “This song” session card (profile / plan upgrade).
   * When true (default), show it for song-download unlock flows.
   */
  showSessionUnlock?: boolean;
  /** In-app path (e.g. /app/console/<id>) to return to after checkout. Defaults to the Studio page. */
  returnPath?: string;
  /** Current AP Credits balance, shown in the header when known */
  creditBalance?: number | null;
  colors: {
    text: string;
    textMuted: string;
    surface: string;
    border: string;
    accent?: string;
    bg?: string;
  };
};

export function ApPaywall({
  open,
  onClose,
  songTitle,
  onUnlocked,
  projectId: projectIdProp,
  showSessionUnlock = true,
  returnPath,
  creditBalance,
  colors: C,
}: Props) {
  const [interval, setInterval] = useState<BillingInterval>("month");
  const [selected, setSelected] = useState<PlanId>(showSessionUnlock ? "session" : "creator");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionQuote, setSessionQuote] = useState<{ baseUsd: number; beatCostUsd: number; totalUsd: number } | null>(null);
  const [creditInfo, setCreditInfo] = useState<{ balance: number | null; songPathCredits: number } | null>(null);
  const [creditBusy, setCreditBusy] = useState(false);

  // Real one-song price for this project (adds the AP beat cost once the free beat is used).
  useEffect(() => {
    if (!open || !showSessionUnlock || !projectIdProp) return;
    let cancelled = false;
    fetch(`/api/projects/${projectIdProp}/checkout`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return;
        if (j.credits && typeof j.credits.songPathCredits === "number") {
          setCreditInfo({
            balance: typeof j.credits.balance === "number" ? j.credits.balance : null,
            songPathCredits: j.credits.songPathCredits,
          });
        }
        if (!j.session) return;
        const q = j.session as { baseUsd: number; beatCostUsd: number; totalUsd: number };
        if (Number.isFinite(q.totalUsd)) setSessionQuote(q);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, showSessionUnlock, projectIdProp]);

  // Pack holder who ran low: lead with topping up, keep $4.99 as the fallback.
  const songCost = creditInfo?.songPathCredits ?? SONG_PATH_CREDITS;
  const knownBalance = creditInfo?.balance ?? creditBalance ?? null;
  const canUseCredits =
    showSessionUnlock && !!projectIdProp && knownBalance != null && knownBalance >= songCost;
  const lowCredits =
    showSessionUnlock && knownBalance != null && knownBalance > 0 && knownBalance < songCost;
  useEffect(() => {
    if (open && lowCredits) setSelected("creator");
  }, [open, lowCredits]);

  useEffect(() => {
    if (open) trackProductEvent("paywall_open", { projectId: projectIdProp || null, returnPath: returnPath || null });
  }, [open, projectIdProp, returnPath]);

  // TikTok funnel: viewing the credit packs / song unlock offer.
  useEffect(() => {
    if (!open) return;
    trackTikTokEvent("ViewContent", {
      contents: [
        {
          content_id: showSessionUnlock ? "song_unlock" : "credits",
          content_type: "product",
          content_name: showSessionUnlock ? "AP Studio song unlock" : "AP Studio credits",
        },
      ],
      currency: "USD",
    });
  }, [open, showSessionUnlock]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const plans = showSessionUnlock ? PLANS : PLANS.filter((plan) => plan.id !== "session");

  async function ensureProjectId(): Promise<string> {
    if (projectIdProp) return projectIdProp;
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "AP Studio plan" }),
    });
    const j = (await res.json().catch(() => ({}))) as {
      project?: { id?: string };
      id?: string;
      error?: string;
    };
    if (!res.ok) throw new Error(j.error || "Could not start checkout");
    const id = j.project?.id || j.id;
    if (!id) throw new Error("Could not start checkout");
    return id;
  }

  async function unlockWithCredits() {
    if (!projectIdProp) return;
    trackProductEvent("checkout_start", { plan: "credits_song_path", projectId: projectIdProp });
    setCreditBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectIdProp}/unlock-with-credits`, {
        method: "POST",
        credentials: "same-origin",
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        if (j.error === "insufficient_credits") {
          setCreditInfo({ balance: typeof j.balance === "number" ? j.balance : 0, songPathCredits: typeof j.songPathCredits === "number" ? j.songPathCredits : songCost });
          throw new Error("Not enough credits. Top up or pay once below.");
        }
        throw new Error(j.error || "Could not unlock with credits");
      }
      onUnlocked?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not unlock with credits");
    } finally {
      setCreditBusy(false);
    }
  }

  async function continuePurchase() {
    trackProductEvent("checkout_start", { plan: selected, projectId: projectIdProp || null });
    const planDef = PLANS.find((p) => p.id === selected);
    const contentName =
      selected === "session" ? "AP Studio song unlock" : `${planDef?.name || selected} credit pack`;
    const checkoutValue =
      selected === "session" && sessionQuote ? sessionQuote.totalUsd : planDef?.priceUsd;
    const tiktokCheckout = {
      contents: [{ content_id: selected, content_type: "product", content_name: contentName }],
      ...(typeof checkoutValue === "number" ? { value: checkoutValue } : {}),
      currency: "USD",
    };
    trackTikTokEvent("InitiateCheckout", tiktokCheckout);
    setBusy(true);
    setError(null);
    try {
      const projectId = await ensureProjectId();
      const res = await fetch(`/api/projects/${projectId}/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: selected,
          interval,
          returnPath,
          unlockSong: showSessionUnlock && !!projectIdProp,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Checkout failed");

      if (j.checkoutUrl) {
        trackTikTokEvent("AddPaymentInfo", tiktokCheckout);
        window.location.href = j.checkoutUrl as string;
        return;
      }
      // Session unlock without external redirect (configured server-side)
      if (j.unlocked) {
        onUnlocked?.();
        onClose();
        return;
      }
      throw new Error(j.message || "Unable to start checkout");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Checkout failed");
    } finally {
      setBusy(false);
    }
  }

  const accent = C.accent || "#c17a12";
  const FONT = "inherit";
  const sheetBg = "#111113";
  const card = "#18181b";
  const line = "rgba(255,255,255,0.08)";
  const text = "#f4f4f5";
  const muted = "#a1a1aa";
  const selectedPlan = plans.find((p) => p.id === selected) || plans[0];
  const beatExtra = sessionQuote && sessionQuote.beatCostUsd > 0 ? sessionQuote : null;
  const priceFor = (plan: (typeof plans)[number]) => {
    const label = planPriceLabel(plan, interval);
    if (plan.id === "session" && beatExtra) return { ...label, primary: formatUsd(beatExtra.totalUsd) };
    return label;
  };
  const selectedPrice = selectedPlan ? priceFor(selectedPlan) : null;

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={showSessionUnlock ? "Unlock your song" : "Get AP Credits"}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 300,
        background: "rgba(0,0,0,0.6)",
        backdropFilter: "blur(6px)",
        WebkitBackdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        animation: "apPwFade .2s ease-out",
        fontFamily: FONT,
      }}
      onClick={onClose}
    >
      <style>{`
        @keyframes apPwFade { from { opacity: 0 } to { opacity: 1 } }
        @keyframes apPwUp { from { transform: translateY(24px); opacity: .6 } to { transform: none; opacity: 1 } }
        .ap-pw-plan { transition: border-color .15s ease, background .15s ease; }
        .ap-pw-plan:active { transform: scale(.995); }
      `}</style>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: 440,
          maxHeight: "92vh",
          overflowY: "auto",
          background: sheetBg,
          borderRadius: "24px 24px 0 0",
          padding: "10px 20px calc(24px + env(safe-area-inset-bottom, 0px))",
          borderTop: `1px solid ${line}`,
          color: text,
          boxShadow: "0 -16px 48px rgba(0,0,0,.5)",
          animation: "apPwUp .25s cubic-bezier(.2,.8,.2,1)",
        }}
      >
        <div style={{ width: 36, height: 4, borderRadius: 99, background: "rgba(255,255,255,0.18)", margin: "0 auto 16px" }} />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: 22, fontWeight: 650, letterSpacing: -0.3, margin: 0, lineHeight: 1.25 }}>
              {showSessionUnlock ? "Unlock your song" : "Get more credits"}
            </h2>
            <p style={{ color: muted, fontSize: 14, margin: "6px 0 0", lineHeight: 1.45 }}>
              {showSessionUnlock
                ? songTitle
                  ? `Download “${songTitle}” or pick a credit pack.`
                  : "Download this song or pick a credit pack."
                : "One-time packs. Credits never expire."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              flexShrink: 0,
              width: 44,
              height: 44,
              borderRadius: 999,
              border: "none",
              background: "rgba(255,255,255,0.08)",
              color: text,
              cursor: "pointer",
              display: "grid",
              placeItems: "center",
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        {knownBalance != null && (
          <div
            style={{
              marginTop: 16,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "12px 14px",
              borderRadius: 14,
              background: card,
              border: `1px solid ${line}`,
            }}
          >
            <span style={{ fontSize: 13, color: muted }}>Your balance</span>
            <span style={{ fontSize: 15, fontWeight: 650, display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span aria-hidden style={{ width: 7, height: 7, borderRadius: 99, background: accent }} />
              {knownBalance.toLocaleString()} credits
            </span>
          </div>
        )}

        {canUseCredits && (
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              disabled={creditBusy}
              onClick={() => void unlockWithCredits()}
              style={{
                width: "100%",
                padding: "15px 18px",
                border: "none",
                borderRadius: 999,
                fontWeight: 650,
                fontSize: 16,
                fontFamily: FONT,
                cursor: creditBusy ? "wait" : "pointer",
                color: "#1A1208",
                background: "linear-gradient(180deg, #FFB089, #E7A961)",
                opacity: creditBusy ? 0.7 : 1,
              }}
            >
              {creditBusy ? "Unlocking…" : `Unlock for ${songCost} credits`}
            </button>
            <p style={{ textAlign: "center", fontSize: 12, color: muted, margin: "8px 0 0" }}>
              {`${(knownBalance! - songCost).toLocaleString()} credits left after this song`}
            </p>
            <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "16px 0 4px", color: muted, fontSize: 12 }}>
              <span style={{ flex: 1, height: 1, background: line }} />
              <span>or pay another way</span>
              <span style={{ flex: 1, height: 1, background: line }} />
            </div>
          </div>
        )}

        {lowCredits && (
          <p style={{ fontSize: 13, color: muted, margin: "12px 0 0", lineHeight: 1.45 }}>
            {`A song needs ${songCost} credits. Top up with a pack, or pay once for this song.`}
          </p>
        )}

        {PLANS.some((p) => p.priceUsdYear) ? (
        <div
          role="tablist"
          style={{
            display: "flex",
            background: card,
            borderRadius: 12,
            padding: 3,
            border: `1px solid ${line}`,
            margin: "16px 0 14px",
          }}
        >
          {(["month", "year"] as BillingInterval[]).map((iv) => (
            <button
              key={iv}
              type="button"
              role="tab"
              aria-selected={interval === iv}
              onClick={() => setInterval(iv)}
              style={{
                flex: 1,
                border: "none",
                borderRadius: 9,
                padding: "9px 12px",
                cursor: "pointer",
                fontWeight: 600,
                fontSize: 13.5,
                fontFamily: FONT,
                background: interval === iv ? "rgba(255,255,255,0.1)" : "transparent",
                color: interval === iv ? text : muted,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              {iv === "month" ? "Single pack" : "Annual"}
              {iv === "year" && <span style={{ fontSize: 11, fontWeight: 700, color: accent }}>−20%</span>}
            </button>
          ))}
        </div>
        ) : null}

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {plans.map((plan) => {
            const price = priceFor(plan);
            const active = selected === plan.id;
            const highlights = plan.features.slice(0, active ? 3 : 2);
            const cartName =
              plan.id === "session" ? "AP Studio song unlock" : `${plan.name} credit pack`;
            const cartValue =
              plan.id === "session"
                ? sessionQuote?.totalUsd ?? plan.priceUsd
                : interval === "year" && plan.priceUsdYear
                  ? plan.priceUsdYear
                  : plan.priceUsd;
            return (
              <button
                key={plan.id}
                type="button"
                className="ap-pw-plan"
                aria-pressed={active}
                onClick={() => {
                  setSelected(plan.id);
                  trackTikTokOnce(
                    `add_to_cart:${projectIdProp || "none"}:${plan.id}:${interval}`,
                    "AddToCart",
                    {
                      contents: [
                        {
                          content_id: plan.id,
                          content_type: "product",
                          content_name: cartName,
                        },
                      ],
                      value: cartValue,
                      currency: "USD",
                    }
                  );
                }}
                style={{
                  textAlign: "left",
                  borderRadius: 16,
                  padding: "14px 16px",
                  cursor: "pointer",
                  border: `1.5px solid ${active ? accent : line}`,
                  background: active ? "rgba(193,122,18,0.06)" : card,
                  color: text,
                  fontFamily: FONT,
                  width: "100%",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <span
                    aria-hidden
                    style={{
                      flexShrink: 0,
                      width: 20,
                      height: 20,
                      borderRadius: 99,
                      border: `2px solid ${active ? accent : "rgba(255,255,255,0.25)"}`,
                      display: "grid",
                      placeItems: "center",
                    }}
                  >
                    {active && <span style={{ width: 10, height: 10, borderRadius: 99, background: accent }} />}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 650, fontSize: 16 }}>{plan.name}</span>
                      {plan.badge && (plan.id === "creator" || plan.id === "band") && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 650,
                            letterSpacing: 0.3,
                            textTransform: "uppercase",
                            padding: "3px 7px",
                            borderRadius: 6,
                            background: "rgba(255,255,255,0.08)",
                            color: muted,
                          }}
                        >
                          {plan.badge}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 12.5, color: muted, marginTop: 3 }}>
                      {plan.perSongHint || (plan.id === "session" ? "This song only" : "")}
                    </div>
                    {plan.id === "session" && beatExtra ? (
                      <div data-testid="session-beat-extra" style={{ fontSize: 12, color: muted, marginTop: 3 }}>
                        {`${formatUsd(beatExtra.baseUsd)} song + ${formatUsd(beatExtra.beatCostUsd)} AP beat (your free beat is used)`}
                      </div>
                    ) : null}
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 17, letterSpacing: -0.2 }}>{price.primary}</div>
                    <div style={{ fontSize: 11.5, color: muted, marginTop: 2 }}>
                      {plan.id === "session" ? "one-time" : interval === "year" ? "per year" : "one-time"}
                    </div>
                  </div>
                </div>
                {highlights.length > 0 && (
                  <ul style={{ listStyle: "none", padding: active ? "12px 0 0 32px" : "10px 0 0 32px", margin: active ? "12px 0 0" : "10px 0 0", borderTop: `1px solid ${line}`, display: "flex", flexDirection: "column", gap: active ? 7 : 5 }}>
                    {highlights.map((f) => (
                      <li key={f} style={{ fontSize: 13, color: muted, display: "flex", gap: 8, alignItems: "flex-start" }}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={text} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" style={{ marginTop: 2, flexShrink: 0 }}><path d="M5 12.5l4.5 4.5L19 7" /></svg>
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </button>
            );
          })}
        </div>

        {error && (
          <p style={{ color: "#f87171", fontSize: 13, marginTop: 12, textAlign: "center" }}>{error}</p>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => void continuePurchase()}
          style={{
            width: "100%",
            marginTop: 18,
            padding: "15px 18px",
            border: "none",
            borderRadius: 999,
            fontWeight: 650,
            fontSize: 16,
            fontFamily: FONT,
            cursor: busy ? "wait" : "pointer",
            color: canUseCredits ? text : "#1A1208",
            background: canUseCredits ? "transparent" : "linear-gradient(180deg, #FFB089, #E7A961)",
            boxShadow: canUseCredits ? `inset 0 0 0 1.5px ${line}` : "none",
            opacity: busy ? 0.7 : 1,
          }}
        >
          {busy
            ? "Working…"
            : selected === "session"
              ? `Unlock for ${selectedPrice?.primary ?? ""}`
              : `Continue · ${selectedPrice?.primary ?? ""}`}
        </button>

        <p style={{ textAlign: "center", fontSize: 12, color: muted, marginTop: 12 }}>
          {showSessionUnlock
            ? "Preview stays free. Download unlocks after purchase."
            : "Secure checkout with Whop."}
        </p>
      </div>
    </div>,
    document.body
  );
}
