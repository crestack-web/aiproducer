import assert from "node:assert/strict";
import {
  LYRIA_DEFAULT_MODEL,
  LyriaMusicProvider,
  buildLyriaPrompt,
  hasOpenRouterKey,
  openRouterApiKey,
} from "../lib/music-generation/lyria-provider";
import { MusicGenerationError } from "../lib/music-generation/types";

const originalFetch = globalThis.fetch;
const originalUpperKey = process.env.OPENROUTER_API_KEY;
const originalLowerKey = process.env.openrouter_api_key;
const originalModel = process.env.LYRIA_MODEL;
const originalBase = process.env.LYRIA_API_BASE;

const audio = Buffer.alloc(1024, 7);
audio.write("ID3", 0, "ascii");
const audioBase64 = audio.toString("base64");

try {
  delete process.env.OPENROUTER_API_KEY;
  process.env.openrouter_api_key = "  test-openrouter-key  ";
  delete process.env.LYRIA_MODEL;
  delete process.env.LYRIA_API_BASE;

  assert.equal(openRouterApiKey(), "test-openrouter-key");
  assert.equal(hasOpenRouterKey(), true);
  assert.equal(LYRIA_DEFAULT_MODEL, "google/lyria-3-pro-preview");

  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(
      JSON.stringify({
        id: "gen-test-lyria",
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: "[[A0]] [[B1]]",
              audio: { data: audioBase64, format: "mp3", transcript: "[[A0]] [[B1]]" },
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const provider = new LyriaMusicProvider();
  const result = await provider.generate({
    projectId: "project-test",
    userId: "user-test",
    prompt: "Warm Rhodes and dusty drums",
    genre: "R&B",
    bpm: 85,
    durationSec: 90,
    kind: "full",
    instrumentalOnly: true,
  });

  assert.equal(requestUrl, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(requestInit?.method, "POST");
  const headers = requestInit?.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer test-openrouter-key");
  const body = JSON.parse(String(requestInit?.body)) as {
    model: string;
    stream: boolean;
    messages: Array<{ role: string; content: string }>;
  };
  assert.equal(body.model, "google/lyria-3-pro-preview");
  assert.equal(body.stream, false);
  assert.equal("modalities" in body, false, "Lyria does not support the speech modalities parameter");
  assert.equal("audio" in body, false, "Lyria does not support speech voice/audio settings");
  assert.equal(body.messages[0]?.role, "user");
  assert.match(body.messages[0]?.content ?? "", /NO VOCALS OR HUMAN VOICE: instruments only\. No singing, rapping, spoken word, choir, humming, lyrics, or vocal samples\./);
  assert.equal(result.buffer.equals(audio), true);
  assert.equal(result.contentType, "audio/mpeg");
  assert.equal(result.extension, "mp3");
  assert.equal(result.providerPredictionId, "gen-test-lyria");
  assert.equal(result.model, "lyria/google/lyria-3-pro-preview");
  assert.equal(result.metadata?.gateway, "openrouter");

  const vocalRequestPrompt = buildLyriaPrompt(
    {
      projectId: "project-test",
      userId: "user-test",
      prompt: "Add a singer and choir",
      instrumentalOnly: true,
    },
    30
  );
  assert.match(
    vocalRequestPrompt,
    /NO VOCALS OR HUMAN VOICE: instruments only\. No singing, rapping, spoken word, choir, humming, lyrics, or vocal samples\.$/,
    "The final instruction must override vocal requests"
  );

  // Also accept an inline content block, used by multimodal chat responses.
  globalThis.fetch = async (): Promise<Response> =>
    new Response(
      JSON.stringify({
        id: "gen-test-inline",
        choices: [
          {
            message: {
              content: [
                { type: "text", text: "[[A0]]" },
                { type: "audio", data: `data:audio/mpeg;base64,${audioBase64}`, mime_type: "audio/mpeg" },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  const inlineResult = await provider.generate({
    projectId: "project-test",
    userId: "user-test",
    prompt: "Inline audio response",
    durationSec: 30,
    kind: "preview",
  });
  assert.equal(inlineResult.buffer.equals(audio), true);
  assert.equal(inlineResult.metadata?.returned_mime_type, "audio/mpeg");

  // Multimodal output can wrap an audio data URI as a URL (not a remote download).
  for (const output of [
    { content: [{ type: "audio_url", audio_url: { url: `data:audio/mpeg;base64,${audioBase64}` } }] },
    { content: null, images: [{ type: "image_url", image_url: { url: `data:audio/mpeg;base64,${audioBase64}` } }] },
  ]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ choices: [{ message: output }] }), { status: 200 });
    };
    const wrapped = await provider.generate({ projectId: "p", userId: "u", prompt: "Beat" });
    assert.equal(wrapped.buffer.equals(audio), true);
    assert.equal(calls, 1, "Inline audio must not be downloaded as an HTTPS URL");
  }

  // Generated audio can be returned inside output_audio or a text data URI.
  for (const content of [
    [{ type: "output_audio", output_audio: { data: audioBase64, format: "mp3" } }],
    [{ type: "text", text: `data:audio/mpeg;base64,${audioBase64}` }],
    [{ type: "audio", audio: { data: audioBase64, format: "mp3" } },
     { type: "audio", audio: { transcript: "Finished" } }],
  ]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    };
    const generated = await provider.generate({ projectId: "p", userId: "u", prompt: "Beat" });
    assert.equal(generated.buffer.equals(audio), true, "Keep all generated audio bytes");
    assert.equal(calls, 1, "Handling a generated beat must not generate or bill again");
  }

  globalThis.fetch = async (): Promise<Response> =>
    new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } }), {
      status: 402,
      headers: { "Content-Type": "application/json" },
    });
  await assert.rejects(
    provider.generate({ projectId: "project-test", userId: "user-test", prompt: "Billing test" }),
    (error: unknown) => {
      assert.ok(error instanceof MusicGenerationError);
      assert.equal(error.errorType, "BILLING_REQUIRED");
      return true;
    }
  );

  console.log("Lyria OpenRouter tests passed");
} finally {
  globalThis.fetch = originalFetch;
  if (originalUpperKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = originalUpperKey;
  if (originalLowerKey === undefined) delete process.env.openrouter_api_key;
  else process.env.openrouter_api_key = originalLowerKey;
  if (originalModel === undefined) delete process.env.LYRIA_MODEL;
  else process.env.LYRIA_MODEL = originalModel;
  if (originalBase === undefined) delete process.env.LYRIA_API_BASE;
  else process.env.LYRIA_API_BASE = originalBase;
}
