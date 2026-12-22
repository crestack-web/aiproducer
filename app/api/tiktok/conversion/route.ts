/**
 * TikTok server-side Conversions API endpoint.
 * TikTok's Measurement API calls this URL when a conversion occurs
 * (e.g., a purchase or signup after clicking a TikTok ad).
 *
 * Expected query params (from TikTok):
 *   - click_id: the TikTok click identifier
 *   - event: the event name (e.g. "Purchase", "CompleteRegistration")
 *   - event_id: optional event ID for dedup
 *   - user_data: optional JSON with user identifiers (email, phone)
 *
 * The server hashes the identifiers and forwards the conversion event
 * to TikTok's Conversions API, improving attribution on iOS and across
 * domains, and when the client-side pixel is blocked.
 */
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const url = new URL(request.url);

  const clickId = url.searchParams.get("click_id") || "";
  const event = url.searchParams.get("event") || "";
  const eventId = url.searchParams.get("event_id") || undefined;
  const userDataRaw = url.searchParams.get("user_data") || "{}";

  let userData: { email?: string; phone?: string } = {};
  try {
    userData = JSON.parse(userDataRaw);
  } catch {
    userData = {};
  }

  // Hash identifiers for advanced matching (SHA-256 hex, lowercase).
  const crypto = require("crypto");
  const emailHash = userData.email ? crypto.createHash("sha256").update(userData.email.trim().toLowerCase()).digest("hex") : null;
  const phoneHash = userData.phone ? crypto.createHash("sha256").update(userData.phone.trim().toLowerCase()).digest("hex") : null;

  // Build the event payload for TikTok's server-to-server endpoint.
  const payload: Record<string, unknown> = {
    click_id: clickId,
    event: event,
  };
  if (eventId) payload.event_id = eventId;
  if (emailHash) payload.email = emailHash;
  if (phoneHash) payload.phone = phoneHash;

  // Forward the conversion to TikTok's Conversions API.
  // SDK base URL uses the pixel ID; the endpoint format is:
  //   https://ads.tiktok.com/event/{pixel_id}
  const pixelId = process.env.TIKTOK_PIXEL_ID || "DCF9O4BC77U4IHGH8HL0";
  const tiktokEndpoint = `https://ads.tiktok.com/event/${pixelId}`;

  try {
    await fetch(tiktokEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    // Always return 2xx so TikTok knows the event was received.
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[tiktok-conversion] forward failed", err);
    // Still return 2xx so TikTok doesn't retry endlessly.
    return NextResponse.json({ ok: true });
  }
}
