/**
 * Produce must render exactly the Console clips: split pieces, trims, moves and deletes.
 * Fake Supabase + locally served WAV takes; runs the real collectVocalsForProduce.
 */
import http from "node:http";
import { collectVocalsForProduce } from "../lib/ap-engine/jobs/collect-vocals";
import { normalizeToInternalPcm } from "../lib/ap-engine/ingestion/normalize";

function wav(seconds: number, freq: number, sr = 44100): Buffer {
  const n = Math.round(seconds * sr);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sr) * 12000), 44 + i * 2);
  return b;
}
const files: Record<string, Buffer> = {
  "/orig.wav": wav(10, 220), "/left.wav": wav(4, 330), "/right.wav": wav(6, 440), "/other.wav": wav(8, 550),
};
const server = http.createServer((req, res) => {
  const f = files[req.url || ""]; if (!f) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", "audio/wav"); res.end(f);
});
await new Promise<void>((r) => server.listen(0, r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

function fakeDb(tables: Record<string, unknown[]>) {
  return {
    from(t: string) {
      const q: any = {
        select: () => q, eq: () => q, order: () => q, in: () => q, not: () => q,
        maybeSingle: () => Promise.resolve({ data: (tables[t] || [])[0] || null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve({ data: tables[t] || [], error: null }).then(ok, bad),
      };
      return q;
    },
  } as any;
}
const T = "task-1", T2 = "task-2";
const task = (meta: Record<string, unknown>) => ({
  id: T, type: "lead", title: "Verse 1 Lead", start_ms: 0, end_ms: 20000, status: "completed",
  active: true, selected_in_plan: true, metadata: meta,
});
const task2 = { id: T2, type: "harmony", title: "Hook Harmony", start_ms: 20000, end_ms: 30000, status: "completed", active: true, selected_in_plan: true, metadata: {} };
const rec = (id: string, file: string, sel: boolean, created: string, task_id = T) => ({
  id, task_id, audio_path: `${base}${file}`, is_selected: sel, timeline_start_ms: 0, created_at: created, metadata: {},
});
async function secs(buf: Buffer) { const n = await normalizeToInternalPcm(buf, "x.wav"); return n.pcm.left.length / n.pcm.sampleRate; }

let fails = 0;
function check(name: string, cond: boolean, detail = "") { console.log(`${cond ? "PASS" : "FAIL"} ${name} ${detail}`); if (!cond) fails++; }

// 1. Split then delete right half: only left half, at its clip position
{
  const db = fakeDb({
    recording_tasks: [task({ console_clips: [{ id: "c1", recording_id: "left", start_ms: 5000, end_ms: 9000, offset_ms: 0 }] }), task2],
    recordings: [rec("orig", "/orig.wav", false, "1"), rec("left", "/left.wav", true, "2"), rec("right", "/right.wav", false, "3"), rec("h", "/other.wav", true, "1", T2)],
  });
  const { vocals, diagnostics } = await collectVocalsForProduce(db, "p");
  const lead = vocals.filter((v) => v.taskId === T);
  check("delete: one lead vocal", lead.length === 1, `got ${lead.length}`);
  check("delete: it is the kept left half", /left\.wav/.test(lead[0]?.pathHint || ""), lead[0]?.pathHint);
  check("delete: placed at clip start", lead[0]?.startMs === 5000, String(lead[0]?.startMs));
  check("delete: 4s long", Math.abs((await secs(lead[0].buffer)) - 4) < 0.05);
  check("other task untouched", vocals.filter((v) => v.taskId === T2).length === 1);
  console.log("  diag:", diagnostics.filter((d) => /console_clips|comp task/.test(d)).join(" | "));
}
// 2. Split, both halves kept: two vocals, each at its own position
{
  const db = fakeDb({
    recording_tasks: [task({ console_clips: [
      { id: "c1", recording_id: "left", start_ms: 5000, end_ms: 9000, offset_ms: 0 },
      { id: "c2", recording_id: "right", start_ms: 9000, end_ms: 15000, offset_ms: 0 }] })],
    recordings: [rec("orig", "/orig.wav", false, "1"), rec("left", "/left.wav", true, "2"), rec("right", "/right.wav", true, "3")],
  });
  const { vocals } = await collectVocalsForProduce(db, "p");
  check("split: two lead vocals", vocals.length === 2, `got ${vocals.length}`);
  check("split: positions 5000/9000", vocals.map((v) => v.startMs).join() === "5000,9000", vocals.map((v) => v.startMs).join());
}
// 3. Trimmed clip: offset 1000, length 2000
{
  const db = fakeDb({
    recording_tasks: [task({ console_clips: [{ id: "c1", recording_id: "orig", start_ms: 3000, end_ms: 5000, offset_ms: 1000 }] })],
    recordings: [rec("orig", "/orig.wav", true, "1")],
  });
  const { vocals } = await collectVocalsForProduce(db, "p");
  check("trim: one vocal of 2s", vocals.length === 1 && Math.abs((await secs(vocals[0].buffer)) - 2) < 0.05);
}
// 4. Stale clips (take changed in Booth -> clip take no longer selected): old behaviour
{
  const db = fakeDb({
    recording_tasks: [task({ console_clips: [{ id: "c1", recording_id: "left", start_ms: 5000, end_ms: 9000 }] })],
    recordings: [rec("left", "/left.wav", false, "2"), rec("other", "/other.wav", true, "3")],
  });
  const { vocals, diagnostics } = await collectVocalsForProduce(db, "p");
  check("stale clips: falls back to take selection", vocals.length === 1 && !diagnostics.some((d) => d.startsWith("console_clips")));
}
// 6. Regression 2026-12-31: pre-Produce WAV repair exclusive-selected a converted
// copy and deselected every clip take. Produce must still render ALL Console clips,
// not only the selected repair take.
{
  const repair = { ...rec("repair", "/other.wav", true, "9"), metadata: { source: "repair_wav" } };
  const db = fakeDb({
    recording_tasks: [task({ console_clips: [
      { id: "c1", recording_id: "left", start_ms: 5000, end_ms: 9000, offset_ms: 0 },
      { id: "c2", recording_id: "right", start_ms: 9000, end_ms: 15000, offset_ms: 0 }] })],
    recordings: [rec("left", "/left.wav", false, "2"), rec("right", "/right.wav", false, "3"), repair],
  });
  const { vocals, diagnostics } = await collectVocalsForProduce(db, "p");
  check("repair-damaged layout: both clips produced", vocals.length === 2, `got ${vocals.length}`);
  check("repair-damaged layout: clip positions kept", vocals.map((v) => v.startMs).join() === "5000,9000", vocals.map((v) => v.startMs).join());
  check("repair-damaged layout: repair take not substituted", !vocals.some((v) => /other\.wav/.test(v.pathHint || "")));
  console.log("  diag:", diagnostics.filter((d) => /console_clips/.test(d)).join(" | "));
}
// 7. No take selected at all: saved clip layout still sounds in full
{
  const db = fakeDb({
    recording_tasks: [task({ console_clips: [
      { id: "c1", recording_id: "left", start_ms: 0, end_ms: 4000, offset_ms: 0 },
      { id: "c2", recording_id: "right", start_ms: 4000, end_ms: 10000, offset_ms: 0 }] })],
    recordings: [rec("left", "/left.wav", false, "2"), rec("right", "/right.wav", false, "3")],
  });
  const { vocals } = await collectVocalsForProduce(db, "p");
  check("unselected layout: both clips produced", vocals.length === 2, `got ${vocals.length}`);
}
// 8. Mute/solo explicit: muted track out, solo isolates, everything else in
{
  const mk = () => fakeDb({
    recording_tasks: [task({ console_clips: [{ id: "c1", recording_id: "left", start_ms: 0, end_ms: 4000, offset_ms: 0 }] }), task2],
    recordings: [rec("left", "/left.wav", true, "2"), rec("h", "/other.wav", true, "1", T2)],
  });
  const muted = await collectVocalsForProduce(mk(), "p", { mutedTaskIds: [T2] });
  check("mute: harmony excluded, lead clips in", muted.vocals.length === 1 && muted.vocals[0].taskId === T, `got ${muted.vocals.length}`);
  const solo = await collectVocalsForProduce(mk(), "p", { soloTaskIds: [T2] });
  check("solo: only harmony", solo.vocals.length === 1 && solo.vocals[0].taskId === T2, `got ${solo.vocals.length}`);
  const none = await collectVocalsForProduce(mk(), "p");
  check("no mute/solo: all tracks in", none.vocals.length === 2, `got ${none.vocals.length}`);
}
// 5. No clips: unchanged behaviour (one vocal per task)
{
  const db = fakeDb({ recording_tasks: [task({})], recordings: [rec("orig", "/orig.wav", true, "1")] });
  const { vocals } = await collectVocalsForProduce(db, "p");
  check("no clips: one vocal", vocals.length === 1);
}
server.close();
if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log("all passed");
