/**
 * Source assertions for the TikTok Pixel install + conversion events.
 * Run: node scripts/test-tiktok-pixel.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const pixel = read("components/tiktok-pixel.tsx");
const conversions = read("components/tiktok-conversions.tsx");
const layout = read("app/layout.tsx");
const auth = read("app/auth/page.tsx");
const paywall = read("components/ap-paywall.tsx");
const welcome = read("app/page.tsx");
const appHome = read("app/app/page.tsx");
const studio = read("app/app/studio/page.tsx");
const whop = read("lib/whop.ts");
const callback = read("app/api/whop/callback/route.ts");

function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
  } else {
    console.log("ok:", msg);
  }
}

// Base pixel
assert(pixel.includes('"DCF94QRC77U3TBBAEV5G"'), "pixel id is installed");
assert(pixel.includes("ttq.load('${TIKTOK_PIXEL_ID}')"), "base snippet loads the pixel");
assert(pixel.includes("ttq.page()"), "base snippet sends the first page view");
assert(pixel.includes("afterInteractive"), "pixel loads after hydration");

// Advanced matching hashes PII client-side
assert(pixel.includes("crypto.subtle.digest(\"SHA-256\""), "identify fields are SHA-256 hashed");
assert(pixel.includes("phone_number"), "identify supports phone_number");
assert(pixel.includes("external_id"), "identify supports external_id");
assert(pixel.includes("if (!Object.keys(data).length) return"), "empty identify payloads are skipped");
assert(pixel.includes("__apTtqQueue"), "events fired before load are queued");

// Conversions
assert(conversions.includes('"CompleteRegistration"') || auth.includes('"CompleteRegistration"'), "signup conversion tracked");
assert(conversions.includes('"Purchase"'), "purchase conversion tracked");
assert(conversions.includes('q.get("pay") !== "success"'), "purchase only fires after a successful checkout");
assert(conversions.includes("trackTikTokOnce"), "purchase fires once per payment");
assert(conversions.includes("TikTokIdentify"), "identify component exported");
assert(conversions.includes("auth.getSession"), "identify reads the signed-in session");
assert(conversions.includes("identifyTikTokUser({ email: user.email, externalId: user.id })"), "session email + id are identified");

// Funnel events
assert(paywall.includes('"ViewContent"'), "paywall view tracked");
assert(paywall.includes('"AddToCart"'), "paywall plan selection tracked");
assert(paywall.includes('"InitiateCheckout"'), "paywall checkout start tracked");
assert(paywall.includes('"AddPaymentInfo"'), "paywall payment handoff tracked");
assert(conversions.includes('"AddToCart"'), "AddToCart helper exported");
assert(welcome.includes("TikTokViewProduct"), "welcome page fires ViewContent");
assert(welcome.includes("TikTokProductLink"), "pricing plan CTAs fire AddToCart");
assert(welcome.includes('contentId="creator"'), "Artist pack is tracked as a product");
assert(welcome.includes('contentId="session"'), "Session is tracked as a product");
assert(appHome.includes('"InitiateCheckout"'), "beat checkout start tracked on home");
assert(studio.includes('"InitiateCheckout"'), "beat checkout start tracked in Studio");
assert(appHome.includes('"AddPaymentInfo"') && studio.includes('"AddPaymentInfo"'), "beat payment handoff tracked");

// Signup + login advanced matching
assert(auth.includes("identifyTikTokUser"), "auth page identifies signed-in users");
assert(auth.includes('"CompleteRegistration"'), "signup fires CompleteRegistration");

// Server callback carries purchase metadata back to the browser
assert(whop.includes("amountUsd?: number"), "fulfillment returns the paid amount");
assert(whop.includes("plan?: string"), "fulfillment returns the purchased plan");
assert(callback.includes('params.set("kind", r.plan)'), "callback forwards the purchased kind");
assert(callback.includes('params.set("paid", String(r.amountUsd))'), "callback forwards the paid value");
assert(callback.includes('params.set("ref", payment.id)'), "callback forwards a payment reference for de-duping");

// Wiring
assert(layout.includes("<TikTokPixel />"), "pixel is mounted in the root layout");
assert(layout.includes("<TikTokIdentify />"), "identify is mounted in the root layout");
assert(layout.includes("<TikTokPurchaseReturn />"), "purchase return tracker is mounted in the root layout");
