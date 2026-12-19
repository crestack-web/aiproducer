import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { MusicGenerationError } from "../lib/music-generation/types";
const source = readFileSync(new URL("../lib/music-generation/service.ts", import.meta.url), "utf8");
const tickSource = source.slice(source.indexOf("export async function tickMusicGenerationJob"), source.indexOf("export async function getMusicGenerationJob")).replace("export async", "async");
const refundSource = source.slice(source.indexOf("async function refundBeatCharge"), source.indexOf("export async function enqueueMusicGeneration"));
const code = new Bun.Transpiler({ loader: "ts" }).transformSync(refundSource + "\n" + tickSource);
for (const debitAmount of [-10, 0]) {
  const job = { id: "job", status: "CREATED", user_id: "user", project_id: "project", idempotency_key: "action", kind: "preview", prompt: "Beat", duration_sec: 30 };
  let submitted = 0;
  let uploads = 0;
  const refunds: Array<Record<string, unknown>> = [];
  const client = {
    from(table: string) {
      let update: Record<string, unknown> | undefined;
      const filters: Record<string, unknown> = {};
      const query = {
        select() { return query; },
        update(value: Record<string, unknown>) { update = value; return query; },
        eq(key: string, value: unknown) { filters[key] = value; return query; },
        single: async () => ({ data: { ...job }, error: null }),
        maybeSingle: async () => {
          if (table === "credit_ledger") return { data: debitAmount ? { amount: debitAmount } : null, error: null };
          if (update && filters.status === "CREATED") {
            if (job.status !== "CREATED") return { data: null, error: null };
            job.status = "SUBMITTING";
            return { data: { id: job.id }, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: (value: unknown) => unknown) {
          if (table === "music_generation_jobs" && update?.status) job.status = String(update.status);
          return Promise.resolve({ data: null, error: null }).then(resolve);
        },
      };
      return query;
    },
  };
  const context = vm.createContext({
    Buffer, Date, Number, String, Object, Error, console: { warn() {}, error() {} },
    MusicGenerationError,
    createServiceClient: () => client,
    getMusicProvider: () => ({ name: "lyria", async generate() {
      submitted++;
      return { buffer: Buffer.alloc(1024), contentType: "audio/mpeg", extension: "mp3", durationSec: 30, model: "lyria/test" };
    } }),
    getMusicGenerationMode: () => "provider",
    logJob() {},
    publicErrorMessage: () => "Beat generation failed",
    beatPath: () => "beat.mp3",
    uploadBuffer: async () => { uploads++; throw new Error("Storage unavailable"); },
    grantCredits: async (opts: Record<string, unknown>) => { refunds.push(opts); return { ok: true }; },
  });
  const tick = vm.runInContext(code + "\ntickMusicGenerationJob", context);
  const outcomes = await Promise.allSettled([tick("job"), tick("job")]);
  assert.equal(submitted, 1, "Concurrent polling must submit only one paid generation");
  assert.equal(uploads, 1, "Generated audio must reach storage once");
  assert.equal(outcomes.filter(x => x.status === "rejected").length, 1);
  assert.equal(job.status, "FAILED");
  assert.equal(refunds.length, debitAmount < 0 ? 1 : 0, "Refund only an actual failed action debit");
  if (debitAmount < 0) {
    assert.equal(refunds[0]?.amount, 10);
    assert.equal(refunds[0]?.idempotencyKey, "beat-refund:beat-charge:action");
  }
  await tick("job");
  assert.equal(submitted, 1, "Failed jobs must not silently regenerate and recharge");
}
assert.match(source, /after\(async \(\) =>/);
for (const path of ["../app/api/music/generate/route.ts", "../app/api/music/generate/[jobId]/route.ts"]) {
  assert.match(readFileSync(new URL(path, import.meta.url), "utf8"), /maxDuration = 300/);
}
console.log("PASS: concurrent polls submit once; post-generation storage failure refunds only actual debits; no silent regeneration; serverless lifetime configured");

const dashboard = readFileSync(new URL("../app/api/projects/[id]/generate-beat/route.ts", import.meta.url), "utf8");
assert.match(dashboard, /beat-b:\$\{enqueued.jobId\}/);
assert.match(dashboard, /after\(async \(\) =>/);
