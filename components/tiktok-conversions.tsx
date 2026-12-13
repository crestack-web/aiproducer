"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  identifyTikTokUser,
  newTikTokEventId,
  trackTikTokOnce,
} from "@/components/tiktok-pixel";

const PLAN_NAMES: Record<string, string> = {
  session: "This song",
  creator: "Artist credit pack",
  band: "Band credit pack",
  pro: "Record Label credit pack",
  beat: "Beat license",
};

let lastIdentified: string | null = null;
let identifyInFlight: Promise<void> | null = null;

/**
 * Identify the signed-in user once per session/user pair.
 * Awaiting this before firing a conversion keeps advanced matching ordered.
 */
function identifyCurrentUser(): Promise<void> {
  if (identifyInFlight) return identifyInFlight;
  identifyInFlight = (async () => {
    try {
      const supabase = createClient();
      const { data } = await supabase.auth.getSession();
      const user = data.session?.user;
      if (!user) return;
      const key = `${user.id}:${user.email || ""}`;
      if (lastIdentified === key) return;
      lastIdentified = key;
      await identifyTikTokUser({ email: user.email, externalId: user.id });
    } catch {
      /* analytics must never break the page */
    } finally {
      identifyInFlight = null;
    }
  })();
  return identifyInFlight;
}

/**
 * TikTok advanced matching for signed-in app pages.
 * Values are SHA-256 hashed in the browser; raw email / user id never reaches TikTok.
 */
export function TikTokIdentify() {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!pathname || !(pathname.startsWith("/app") || pathname.startsWith("/onboarding"))) return;
    void identifyCurrentUser();
  }, [pathname]);

  return null;
}

/**
 * Whop sends buyers back with `?pay=success&kind=…&paid=…&ref=…`.
 * Fire one Purchase conversion per payment, even if the page is refreshed.
 */
export function TikTokPurchaseReturn() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const q = new URLSearchParams(window.location.search);
    if (q.get("pay") !== "success") return;

    const kind = (q.get("kind") || (q.get("beat_unlocked") === "1" ? "beat" : "session")).toLowerCase();
    const contentName = PLAN_NAMES[kind] || "AP Studio purchase";
    const paid = Number(q.get("paid"));
    const value = Number.isFinite(paid) ? paid : undefined;
    const ref = q.get("ref") || `${kind}:${window.location.pathname}`;

    void (async () => {
      await identifyCurrentUser();
      const eventId = await newTikTokEventId("purchase", ref);
      trackTikTokOnce(
        `purchase:${ref}`,
        "Purchase",
        {
          contents: [
            { content_id: kind, content_type: "product", content_name: contentName },
          ],
          ...(value != null ? { value } : {}),
          currency: "USD",
        },
        { event_id: eventId }
      );
    })();
  }, []);

  return null;
}
