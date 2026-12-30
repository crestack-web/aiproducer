/**
 * AP model layer: tier resolution, OpenRouter-first, Mistral fallback,
 * kill switch. Network is mocked; no provider spend.
 */
import assert from "node:assert";

process.env.OPENROUTER_API_KEY = "test-openrouter-key";
process.env.MISTRAL_API_KEY = "test-mistral-key";
delete process.env.OPENROUTER_CHAT_MODEL;
delete process.env.OPENROUTER_PLAN_MODEL;
delete process.env.OPENROUTER_LIGHT_MODEL;
delete process.env.AP_OPENROUTER_TEXT;

const { apChat, apModelForTier, apModelInfo, isApModelConfigured } = await import(
  "../lib/providers/ap-model.ts"
);

assert.equal(apModelForTier("chat"), "anthropic/claude-sonnet-5.6");
assert.equal(apModelForTier("plan"), "anthropic/claude-sonnet-5.6");
assert.equal(apModelForTier("light"), "openai/gpt-6.1-terra");
process.env.OPENROUTER_CHAT_MODEL = "google/gemini-helium";
assert.equal(apModelForTier("chat"), "google/gemini-helium");
delete process.env.OPENROUTER_CHAT_MODEL;
assert.equal(isApModelConfigured(), true);
assert.deepEqual(apModelInfo("plan"), {
  provider: "openrouter",
  model: "anthropic/claude-sonnet-5.6",
});

const calls: { url: string; body: Record<string, unknown> }[] = [];
let openRouterFails = false;
globalThis.fetch = (async (url: string, init: { body: string }) => {
  const body = JSON.parse(init.body) as Record<string, unknown>;
  calls.push({ url: String(url), body });
  const isOpenRouter = String(url).includes("openrouter");
  if (isOpenRouter && openRouterFails) {
    return new Response("nope", { status: 502 });
  }
  return Response.json({
    choices: [{ message: { content: isOpenRouter ? "flagship reply" : "mistral reply" } }],
  });
}) as typeof fetch;

// OpenRouter first, correct tier model + JSON mode forwarded.
const ok = await apChat([{ role: "user", content: "hi" }], {
  tier: "chat",
  maxTokens: 1200,
  responseFormat: "json_object",
});
assert.equal(ok.provider, "openrouter");
assert.equal(ok.model, "anthropic/claude-sonnet-5.6");
assert.equal(ok.text, "flagship reply");
assert.equal(calls[0].body.model, "anthropic/claude-sonnet-5.6");
assert.deepEqual(calls[0].body.response_format, { type: "json_object" });
assert.equal(calls[0].body.max_tokens, 1200);

// OpenRouter failure -> Mistral fallback, exactly one flagship attempt.
openRouterFails = true;
calls.length = 0;
const fb = await apChat([{ role: "user", content: "hi" }], { tier: "plan", maxTokens: 2500 });
assert.equal(fb.provider, "mistral");
assert.equal(fb.text, "mistral reply");
assert.equal(calls.filter((c) => c.url.includes("openrouter")).length, 1);
assert.equal(calls.filter((c) => c.url.includes("mistral")).length, 1);

// Kill switch -> Mistral only, no OpenRouter attempt.
process.env.AP_OPENROUTER_TEXT = "0";
calls.length = 0;
const ks = await apChat([{ role: "user", content: "hi" }], { tier: "light" });
assert.equal(ks.provider, "mistral");
assert.equal(calls.filter((c) => c.url.includes("openrouter")).length, 0);
assert.deepEqual(apModelInfo("chat").provider, "mistral");
delete process.env.AP_OPENROUTER_TEXT;

console.log("test-ap-model: all assertions passed");
