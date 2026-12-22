/**
 * fetch() with a hard timeout for paid-provider calls.
 *
 * A hung provider socket must never defeat poll caps or the route's
 * maxDuration: every provider submit/poll/download goes through here.
 * The abort signal stays attached to the Response, so it also bounds
 * reading the body (res.text()/arrayBuffer()), not just the headers.
 *
 * Defaults by call shape (override per call, or globally with
 * PROVIDER_FETCH_TIMEOUT_MS):
 *   submit/ack   ~60s   (async task creation)
 *   poll/status  ~30s
 *   download     ~120s  (audio bytes)
 * Sync generation endpoints (ElevenLabs/Lyria music) pass a longer
 * explicit timeout because the response IS the generation.
 */

export const PROVIDER_SUBMIT_TIMEOUT_MS = 60_000;
export const PROVIDER_POLL_TIMEOUT_MS = 30_000;
export const PROVIDER_DOWNLOAD_TIMEOUT_MS = 120_000;

function envTimeoutMs(): number | null {
  const n = Math.floor(Number(process.env.PROVIDER_FETCH_TIMEOUT_MS));
  return Number.isFinite(n) && n >= 1_000 ? n : null;
}

export function isFetchTimeoutError(e: unknown): boolean {
  return (
    e instanceof Error &&
    (e.name === "TimeoutError" || e.name === "AbortError")
  );
}

export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs: number = PROVIDER_SUBMIT_TIMEOUT_MS
): Promise<Response> {
  const ms = envTimeoutMs() ?? timeoutMs;
  const timeoutSignal = AbortSignal.timeout(ms);
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  return fetch(input, { ...init, signal });
}
