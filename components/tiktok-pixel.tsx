"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

/** TikTok Pixel ID (safe to expose — it is a public browser identifier). */
export const TIKTOK_PIXEL_ID = "DCF94QRC77U3TBBAEV5G";

type TikTokTrackOptions = { event_id?: string };

type TikTokQueue = {
  page: (params?: Record<string, unknown>) => void;
  track: (
    event: string,
    params?: Record<string, unknown>,
    options?: TikTokTrackOptions
  ) => void;
  identify: (data: Record<string, string>) => void;
};

declare global {
  interface Window {
    ttq?: TikTokQueue;
    /** Events fired before the pixel script loads; flushed by the component below. */
    __apTtqQueue?: Array<(ttq: TikTokQueue) => void>;
  }
}

function withTtq(run: (ttq: TikTokQueue) => void): void {
  if (typeof window === "undefined") return;
  const ttq = window.ttq;
  if (ttq) {
    try {
      run(ttq);
    } catch {
      /* analytics must never break the UI */
    }
    return;
  }
  (window.__apTtqQueue ||= []).push(run);
}

/** Run any events queued before the TikTok base snippet executed. */
export function flushTikTokQueue(): void {
  if (typeof window === "undefined") return;
  const queued = window.__apTtqQueue;
  const ttq = window.ttq;
  if (!ttq || !queued?.length) return;
  window.__apTtqQueue = [];
  for (const run of queued) {
    try {
      run(ttq);
    } catch {
      /* keep flushing the rest */
    }
  }
}

/** Fire a TikTok standard/custom event, e.g. `CompleteRegistration`. */
export function trackTikTokEvent(
  event: string,
  params?: Record<string, unknown>,
  options?: TikTokTrackOptions
): void {
  withTtq((ttq) => ttq.track(event, params, options));
}

/**
 * Fire an event at most once per browser session.
 * Use for purchase confirmations where a refresh must not create a second conversion.
 */
export function trackTikTokOnce(
  key: string,
  event: string,
  params?: Record<string, unknown>,
  options?: TikTokTrackOptions
): void {
  if (typeof window === "undefined") return;
  const storageKey = `ap_ttq:${key}`;
  try {
    if (sessionStorage.getItem(storageKey)) return;
    sessionStorage.setItem(storageKey, "1");
  } catch {
    /* storage can be blocked — still send the event */
  }
  trackTikTokEvent(event, params, options);
}

function normalizeForHash(value: string, kind: "email" | "phone" | "id"): string {
  const trimmed = value.trim();
  if (kind === "email") return trimmed.toLowerCase();
  if (kind === "phone") return trimmed.replace(/[^\d]/g, "");
  return trimmed;
}

async function sha256Hex(value: string): Promise<string | null> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return null;
    const bytes = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

/**
 * SHA-256 hash a value for TikTok advanced matching.
 * Returns null when Web Crypto is unavailable (e.g. non-HTTPS), so raw PII is never sent.
 */
export async function hashTikTokValue(
  value: string,
  kind: "email" | "phone" | "id" = "id"
): Promise<string | null> {
  const normalized = normalizeForHash(value, kind);
  if (!normalized) return null;
  return sha256Hex(normalized);
}

/** Deterministic, hashed event id used by TikTok to de-duplicate events. */
export async function newTikTokEventId(
  ...parts: Array<string | number>
): Promise<string | undefined> {
  const hash = await sha256Hex(parts.join(":"));
  return hash || undefined;
}

type IdentifyInput = {
  email?: string | null;
  phone?: string | null;
  externalId?: string | null;
};

/**
 * TikTok advanced matching. Email / phone / external id are hashed client-side;
 * if hashing is unavailable nothing is sent.
 */
export async function identifyTikTokUser(input: IdentifyInput): Promise<void> {
  if (typeof window === "undefined") return;
  const [email, phoneNumber, externalId] = await Promise.all([
    input.email ? hashTikTokValue(input.email, "email") : Promise.resolve(null),
    input.phone ? hashTikTokValue(input.phone, "phone") : Promise.resolve(null),
    input.externalId ? hashTikTokValue(input.externalId, "id") : Promise.resolve(null),
  ]);
  const data: Record<string, string> = {};
  if (email) data.email = email;
  if (phoneNumber) data.phone_number = phoneNumber;
  if (externalId) data.external_id = externalId;
  if (!Object.keys(data).length) return;
  withTtq((ttq) => ttq.identify(data));
}

/**
 * TikTok Pixel base code + App Router page views.
 * The base snippet installs the `ttq` queue and sends the first `ttq.page()`;
 * client-side navigations are reported below so every route counts as a view.
 */
export function TikTokPixel() {
  const pathname = usePathname();
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    flushTikTokQueue();
  }, []);

  useEffect(() => {
    if (!pathname) return;
    if (lastPath.current === pathname) return;
    const isInitialLoad = lastPath.current === null;
    lastPath.current = pathname;
    // The base snippet already sent the first page view for this load.
    if (isInitialLoad) return;
    try {
      window.ttq?.page();
    } catch {
      /* pixel not ready — never block navigation */
    }
  }, [pathname]);

  return (
    <Script id="tiktok-pixel" strategy="afterInteractive" onReady={flushTikTokQueue}>
      {`!function (w, d, t) {
  w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie","holdConsent","revokeConsent","grantConsent"],ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.instance=function(t){for(
var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e},ttq.load=function(e,n){var r="https://analytics.tiktok.com/i18n/pixel/events.js",o=n&&n.partner;ttq._i=ttq._i||{},ttq._i[e]=[],ttq._i[e]._u=r,ttq._t=ttq._t||{},ttq._t[e]=+new Date,ttq._o=ttq._o||{},ttq._o[e]=n||{};n=document.createElement("script")
;n.type="text/javascript",n.async=!0,n.src=r+"?sdkid="+e+"&lib="+t;e=document.getElementsByTagName("script")[0];e.parentNode.insertBefore(n,e)};

  ttq.load('${TIKTOK_PIXEL_ID}');
  ttq.page();
}(window, document, 'ttq');`}
    </Script>
  );
}
