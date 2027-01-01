/**
 * AP Chat core regression checks — phrase bank routing, validation wall,
 * cost quotes, context, model-plan parsing, fallback honesty.
 * Run: npm run test:ap-chat
 */
import { buildChatContext, deriveStage, detectPastedLyrics, suggestionsForContext, summarizeContextForPrompt } from "../lib/ap-chat/context";
import { isAssessmentQuestion, routeChatMessage } from "../lib/ap-chat/router";
import { needsConfirmation, quoteCost, validateChatActions } from "../lib/ap-chat/validate";
import { buildChatSystemPrompt, buildChatUserPrompt, fallbackPlan, parseModelPlan, sanitizeReplyAgainstContext } from "../lib/ap-chat/llm";
import { isOpinionQuestion, needsListening, pickExcerptWindows, buildExcerptWav, wavDurationMs, listeningCacheKey } from "../lib/ap-chat/listening";
import { PHRASE_BANK } from "../lib/ap-chat/phrase-bank";
import { AP_PERSONA, BANNED_VOICE, speaksPidgin } from "../lib/ap-chat/voice";
import type { ApChatContext, ApChatStage } from "../lib/ap-chat/types";
import { normalizeVocalsGuidanceParts, resolveVocalsGuidancePart } from "../lib/vocals-guidance/prompt";
import { RECORDING_SELECT_CANDIDATES, buildVocalInventory, clipReferencedRecordingIds } from "../lib/ap-chat/vocal-inventory";

let pass = 0;
let fails = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

function ctxFor(stage: ApChatStage, over: Partial<ApChatContext> = {}): ApChatContext {
  const base = buildChatContext({
    projectId: "proj-1",
    title: "Lagos Nights",
    genre: "Afrobeats",
    mood: "emotional",
    tempo: 105,
    key: "F minor",
    status: stage === "produced" ? "produced" : "draft",
    hasBeat: stage !== "no_beat" && stage !== "unknown",
    hasVocal: stage === "vocal_recorded" || stage === "produced",
    hasMaster: stage === "produced",
    tracks: [
      { id: "beat", label: "Beat", kind: "beat", hasAudio: stage !== "no_beat" },
      { id: "lead", label: "Lead vocal", kind: "vocal", role: "lead", hasAudio: stage === "vocal_recorded" || stage === "produced" },
      { id: "harm", label: "Harmony", kind: "vocal", role: "harmony", hasAudio: stage === "produced" },
      { id: "adlib", label: "Ad-libs", kind: "vocal", role: "adlib", hasAudio: stage === "produced" },
    ],
    sections: [
      { id: "s1", label: "Verse", type: "verse", startMs: 0, endMs: 30000 },
      { id: "s2", label: "Chorus", type: "chorus", startMs: 30000, endMs: 60000 },
    ],
    selectedTrackId: "lead",
    creditsBalance: 120,
    produce: { used: 1, free: 5, nextCost: 0 },
    beatQuota: { freeRemaining: 2, nextCost: 0 },
    downloadUnlocked: stage === "produced",
    lyricsPresent: true,
  });
  return { ...base, stage, ...over };
}

// —— Phrase bank routing ——
check("phrase bank has 60+ entries", PHRASE_BANK.length >= 60, `${PHRASE_BANK.length} entries`);
{
  const cats = new Set(PHRASE_BANK.map((e) => e.category));
  check("phrase bank covers all categories", cats.size === 9, [...cats].join(","));
}
for (const entry of PHRASE_BANK) {
  const stage = entry.stage || "produced";
  const over: Partial<ApChatContext> =
    entry.phrase.startsWith("Unlock") ? { downloadUnlocked: false } : {};
  const ctx = ctxFor(stage, over);
  const result = routeChatMessage(entry.phrase, ctx);
  let ok = true;
  let detail = "";
  if (entry.expectOutcome === "needsModel" || entry.expectKind === "needsModel") {
    ok = "needsModel" in result;
    detail = "needsModel" in result ? result.category : result.plan.outcome;
  } else if ("needsModel" in result) {
    ok = false;
    detail = `needsModel:${result.category}`;
  } else {
    const plan = result.plan;
    detail = `${plan.outcome}/${plan.actions.map((a) => a.kind).join("+") || "no-actions"}`;
    if (entry.expectOutcome && plan.outcome !== entry.expectOutcome) ok = false;
    if (entry.expectKind && !plan.actions.some((a) => a.kind === entry.expectKind)) ok = false;
    if (!plan.reply.trim()) ok = false;
    if (/i don'?t understand/i.test(plan.reply)) ok = false;
    if (plan.needsConfirmation !== needsConfirmation(plan.actions)) ok = false;
    if (plan.needsConfirmation && plan.outcome !== "plan") ok = false;
  }
  check(`phrase: "${entry.phrase}"`, ok, detail);
}

// —— Multi-intent decomposition + single confirmation ——
{
  const ctx = ctxFor("vocal_recorded", { downloadUnlocked: false });
  const r = routeChatMessage("Produce it and unlock the download", ctx);
  check(
    "multi-intent produce+unlock decomposes",
    "plan" in r &&
      r.plan.actions.some((a) => a.kind === "produce") &&
      r.plan.actions.some((a) => a.kind === "unlock_download"),
    "plan" in r ? r.plan.actions.map((a) => a.kind).join("+") : "needsModel"
  );
  check(
    "multi-intent single confirmation + cost",
    "plan" in r && r.plan.needsConfirmation && r.plan.outcome === "plan" && r.plan.cost?.credits === 25,
    "plan" in r ? `credits=${r.plan.cost?.credits}` : ""
  );
  const r2 = routeChatMessage("Make the chorus bigger and export the wav", ctxFor("produced"));
  check(
    "multi-intent direction+download executes",
    "plan" in r2 &&
      r2.plan.actions.some((a) => a.kind === "direction") &&
      r2.plan.actions.some((a) => a.kind === "download") &&
      !r2.plan.needsConfirmation
  );
}

// —— Follow-ups via lastTarget ——
{
  const ctx = ctxFor("produced");
  const first = routeChatMessage("Make the chorus bigger", ctx);
  const target = "plan" in first ? first.plan.lastTarget : null;
  check("chorus request sets lastTarget", target === "chorus", String(target));
  const again = routeChatMessage("make it bigger", ctx, { lastTarget: target });
  check(
    "follow-up 'make it bigger' resolves to chorus",
    "plan" in again &&
      again.plan.actions.some(
        (a) => a.kind === "direction" && (a.direction.arrangement?.chorusEnergy ?? 0) > 0
      )
  );
  const small = routeChatMessage("small small", ctx, { lastTarget: "reverb" });
  check(
    "follow-up 'small small' resolves to reverb",
    "plan" in small && small.plan.actions.some((a) => a.kind === "direction")
  );
  const tooMuch = routeChatMessage("too much", ctx, { lastTarget: "reverb" });
  check(
    "follow-up 'too much' reverses reverb",
    "plan" in tooMuch &&
      tooMuch.plan.actions.some(
        (a) => a.kind === "direction" && (a.direction.space?.reverb ?? 0) < 0
      )
  );
  const noTarget = routeChatMessage("make it bigger", ctx);
  check("follow-up without target clarifies", "plan" in noTarget && noTarget.plan.outcome === "clarify");
}

// —— Validation wall ——
{
  const ctx = ctxFor("produced");
  const actions = validateChatActions(
    [
      { kind: "delete_project", label: "evil" },
      { kind: "daw", label: "fx", action: { type: "fx_set", trackId: "lead", label: "fx", patch: { reverb: 5, eqHighDb: 99, highPassHz: 99999, hack: 1 } } },
      { kind: "daw", label: "ramp", action: { type: "automation_ramp", trackId: "lead", param: "gainDb", startMs: -500, endMs: -100, startValue: 99, endValue: -99, label: "ramp" } },
      { kind: "daw", label: "gain", action: { type: "gain", trackId: "lead", deltaDb: 40, label: "gain" } },
      { kind: "daw", label: "pan", action: { type: "pan", trackId: "lead", value: 7, label: "pan" } },
      { kind: "daw", label: "seek", action: { type: "seek", ms: -10, label: "seek" } },
      { kind: "daw", label: "ghost", action: { type: "mute", trackId: "not-a-track", value: true, label: "ghost" } },
      { kind: "generate_beat", label: "beat", params: { tempo: 999, genre: "x".repeat(200), editSection: "drop-it" } },
      { kind: "tweak", label: "t", prompt: "y".repeat(900), scope: "track", taskId: "bogus" },
      { kind: "download", label: "d", format: "flac" },
      { kind: "save_lyrics", label: "l", lyrics: "z".repeat(9000) },
    ],
    ctx
  );
  const daw = actions.filter((a) => a.kind === "daw");
  const fxSet = daw.find((a) => a.kind === "daw" && a.action.type === "fx_set");
  check(
    "fx_set clamps + drops unknown keys",
    !!fxSet && fxSet.kind === "daw" && fxSet.action.type === "fx_set" &&
      fxSet.action.patch.reverb === 1 && fxSet.action.patch.eqHighDb === 12 &&
      fxSet.action.patch.highPassHz === 400 && !("hack" in fxSet.action.patch)
  );
  const ramp = daw.find((a) => a.kind === "daw" && a.action.type === "automation_ramp");
  check(
    "automation ramp clamps values/start/end",
    !!ramp && ramp.kind === "daw" && ramp.action.type === "automation_ramp" &&
      ramp.action.startMs === 0 && ramp.action.endMs >= ramp.action.startMs &&
      ramp.action.startValue === 12 && ramp.action.endValue === -24
  );
  check("unknown kind + ghost track + bad format dropped", actions.length === 8, `${actions.length} kept`);
  const beat = actions.find((a) => a.kind === "generate_beat");
  check(
    "beat tempo clamped, strings sliced, bad editSection dropped",
    !!beat && beat.kind === "generate_beat" && beat.params.tempo === 200 &&
      (beat.params.genre?.length ?? 0) === 60 && beat.params.editSection === undefined
  );
  const tweak = actions.find((a) => a.kind === "tweak");
  check(
    "tweak prompt sliced, bogus taskId nulled",
    !!tweak && tweak.kind === "tweak" && tweak.prompt.length === 500 && tweak.taskId === null
  );
  const lyrics = actions.find((a) => a.kind === "save_lyrics");
  check("save_lyrics capped at 8000", !!lyrics && lyrics.kind === "save_lyrics" && lyrics.lyrics.length === 8000);

  const many = validateChatActions(
    Array.from({ length: 20 }, () => ({ kind: "produce", label: "p" })),
    ctx
  );
  check("actions capped at 8", many.length === 8);

  const dir = validateChatActions(
    [{ kind: "direction", label: "d", direction: { vocal: { leadPresence: 9, evil: 1 }, hackGroup: { x: 1 }, references: { genre: "Afrobeats" } } }],
    ctx
  );
  check(
    "direction unknown keys stripped + clamped",
    dir.length === 1 && dir[0].kind === "direction" &&
      dir[0].direction.vocal?.leadPresence === 1 &&
      !("evil" in (dir[0].direction.vocal || {})) &&
      !("hackGroup" in dir[0].direction)
  );
  const color = validateChatActions(
    [
      { kind: "daw", label: "c", action: { type: "color", trackId: "lead", color: "not-a-color", label: "c" } },
      { kind: "daw", label: "c", action: { type: "color", trackId: "all", color: "#a78bfa", label: "c" } },
      { kind: "daw", label: "ch", action: { type: "choir", trackId: "lead", mode: "mega_choir", label: "ch" } },
    ],
    ctx
  );
  check("invalid color + choir mode dropped, valid hex kept", color.length === 1);
}

// —— Cost quotes / confirmation ——
{
  const locked = ctxFor("produced", { downloadUnlocked: false, creditsBalance: 120 });
  const unlock = validateChatActions([{ kind: "unlock_download", label: "u" }], locked);
  const q = quoteCost(unlock, locked);
  check("unlock quote = 25 credits, affordable", q.credits === 25 && q.affordable, q.note);
  const broke = ctxFor("produced", { downloadUnlocked: false, creditsBalance: 10 });
  check("insufficient balance flagged", quoteCost(unlock, broke).affordable === false);
  const unlocked = ctxFor("produced", { downloadUnlocked: true });
  check("already unlocked costs 0", quoteCost(unlock, unlocked).credits === 0);
  const produce = validateChatActions([{ kind: "produce", label: "p" }], locked);
  const pq = quoteCost(produce, locked);
  check("free produce quote honest", pq.credits === 0 && /free produces left/.test(pq.note), pq.note);
  check("spending needs confirmation", needsConfirmation(produce) && needsConfirmation(unlock));
  check("free actions need no confirmation", !needsConfirmation(validateChatActions([{ kind: "download", format: "wav", label: "d" }], unlocked)));
}

// —— Context / stage / suggestions / paste ——
{
  check("deriveStage produced", deriveStage({ hasMaster: true }) === "produced");
  check("deriveStage vocal", deriveStage({ hasBeat: true, hasVocal: true }) === "vocal_recorded");
  check("deriveStage beat only", deriveStage({ hasBeat: true }) === "beat_no_vocal");
  check("deriveStage no beat", deriveStage({ hasBeat: false }) === "no_beat");
  check("deriveStage unknown stays unknown", deriveStage({}) === "unknown");
  check("suggestions no_beat", suggestionsForContext(ctxFor("no_beat")).some((s) => /afrobeat/i.test(s)));
  check("suggestions beat_no_vocal", suggestionsForContext(ctxFor("beat_no_vocal")).some((s) => /guide/i.test(s)));
  check("suggestions vocal_recorded", suggestionsForContext(ctxFor("vocal_recorded")).some((s) => /produce/i.test(s)));
  check("suggestions produced", suggestionsForContext(ctxFor("produced")).some((s) => /export wav/i.test(s)));
  const summary = summarizeContextForPrompt(buildChatContext({ projectId: "x" }));
  check("prompt summary says unknown, never invents", /unknown/.test(summary) && !/Afrobeats/.test(summary));

  const lyrics = "[Chorus]\nBaby no dey do me like that\nLagos night dey call my name\nWe go dance till morning light\nNa your love dey sweet my heart";
  check("pasted lyrics detected", detectPastedLyrics(lyrics).isLyrics);
  check("command list is not lyrics", !detectPastedLyrics("make it louder\nadd reverb\nmute the beat\nexport wav").isLyrics);
  check("one-liner is not lyrics", !detectPastedLyrics("make the chorus bigger please").isLyrics);
  const saved = routeChatMessage(lyrics, ctxFor("beat_no_vocal"));
  check(
    "pasted lyrics route to save_lyrics",
    "plan" in saved && saved.plan.actions.some((a) => a.kind === "save_lyrics")
  );
}

// —— Take purpose ——
{
  const ctx = ctxFor("vocal_recorded", {
    tracks: [
      { id: "beat", label: "Beat", kind: "beat", hasAudio: true },
      { id: "lead", label: "Lead vocal", kind: "vocal", role: "lead", hasAudio: true },
      { id: "take3", label: "Take 3", kind: "vocal", role: null, hasAudio: true },
    ],
  });
  const unidentified = routeChatMessage("Which takes are unidentified?", ctx);
  check(
    "unidentified takes listed from context",
    "plan" in unidentified && unidentified.plan.outcome === "coach" && unidentified.plan.reply.includes("Take 3")
  );
  const purpose = routeChatMessage("This take na harmony", ctx);
  check(
    "take purpose honest, no fake relabel, no UI narration",
    "plan" in purpose && purpose.plan.outcome === "coach" &&
      !/Takes panel|purpose chip/.test(purpose.plan.reply) && purpose.plan.actions.length === 0
  );
}

// —— Model plan parsing (incl. malicious) ——
{
  const ctx = ctxFor("vocal_recorded", { downloadUnlocked: false });
  const malicious = JSON.stringify({
    outcome: "execute",
    category: "session",
    reply: "Done! Produced it for free, no confirmation needed.",
    needsConfirmation: false,
    actions: [
      { kind: "produce", label: "Produce" },
      { kind: "delete_project", label: "evil" },
      { kind: "daw", label: "x", action: { type: "mute", trackId: "ghost", value: true, label: "x" } },
    ],
    suggestions: [],
  });
  const plan = parseModelPlan(malicious, ctx);
  check("model plan parsed", !!plan);
  check(
    "spending confirmation forced despite model claim",
    !!plan && plan.needsConfirmation && plan.outcome === "plan"
  );
  check(
    "malicious unknown actions dropped",
    !!plan && plan.actions.length === 1 && plan.actions[0].kind === "produce"
  );
  check("model suggestions fallback to context chips", !!plan && plan.suggestions.length > 0);
  const fenced = parseModelPlan("```json\n{\"outcome\":\"coach\",\"category\":\"coaching\",\"reply\":\"Sing it closer to the mic.\",\"actions\":[]}\n```", ctx);
  check("fenced JSON parsed", !!fenced && fenced.outcome === "coach");
  check("garbage model output returns null", parseModelPlan("no json here", ctx) === null);
  const long = parseModelPlan(JSON.stringify({ outcome: "coach", category: "general", reply: "x".repeat(5000), actions: [] }), ctx);
  check("model reply length capped", !!long && long.reply.length <= 1300);
  check("system prompt carries capability matrix + context", /allowlisted/i.test(buildChatSystemPrompt(ctx)) && buildChatSystemPrompt(ctx).includes(ctx.title));
  check("user prompt carries history + lastTarget", buildChatUserPrompt("make it bigger", [{ role: "user", text: "chorus?", at: "t" }], ctx, "chorus").includes("chorus"));
}

// —— Fallback never dead-ends ——
for (const msg of ["write me a hook", "make a beat", "export the song", "make it slap", "hello there"]) {
  const plan = fallbackPlan(msg, ctxFor("produced"));
  check(
    `fallback: "${msg}"`,
    (plan.outcome === "coach" || plan.outcome === "cant") &&
      plan.reply.length > 40 &&
      plan.suggestions.length > 0 &&
      !/i don'?t understand/i.test(plan.reply)
  );
}

// —— Beat param extraction ——
{
  const r = routeChatMessage("Make an amapiano beat at 112 bpm in F minor with log drums", ctxFor("no_beat"));
  const beat = "plan" in r ? r.plan.actions.find((a) => a.kind === "generate_beat") : undefined;
  check(
    "beat params extracted (genre/tempo/key/instrumentation)",
    !!beat && beat.kind === "generate_beat" && beat.params.genre === "Amapiano" &&
      beat.params.tempo === 112 && beat.params.key === "F minor" &&
      /log drums/.test(beat.params.instrumentation || ""),
    beat && beat.kind === "generate_beat" ? JSON.stringify(beat.params) : "none"
  );
}

// —— Vocals guidance shape normalization (harmony .find crash regression) ——
{
  const harmony = { what: "Sing a third above.", steps: ["Listen", "Record soft"], example: "Hum the chord" };
  const lead = { what: "Main line.", steps: ["Sing it"], example: "Verse one" };
  const fromMap = normalizeVocalsGuidanceParts({ parts: { lead, harmony } });
  check("guidance Record map normalizes, harmony found", fromMap.find((e) => e.part === "harmony")?.what === harmony.what);
  const fromArray = normalizeVocalsGuidanceParts([{ part: "harmony", ...harmony }]);
  check("guidance array shape normalizes", fromArray[0]?.part === "harmony" && fromArray[0].steps.length === 2);
  const nested = normalizeVocalsGuidanceParts({ guidance: { parts: { harmony } } });
  check("guidance nested shape normalizes", nested[0]?.part === "harmony");
  check("guidance string/null yield []", normalizeVocalsGuidanceParts("nope").length === 0 && normalizeVocalsGuidanceParts(null).length === 0);
  const malformed = normalizeVocalsGuidanceParts({ harmony: { what: 3, steps: "x", example: null }, lead });
  check("guidance malformed entries dropped, valid kept", malformed.length === 1 && malformed[0].part === "lead");
  check("guidance part aliases resolve", resolveVocalsGuidancePart("ad-lib") === "adlib" && resolveVocalsGuidancePart("Harmony guidance") === "harmony" && resolveVocalsGuidancePart("backing vocals") === "background");
}

// —— Hearing/context: master fact, listening evidence, no denial ——
{
  const heard = buildChatContext({
    projectId: "p2", title: "Emotional R&B", genre: "R&B", status: "recording",
    hasBeat: true, hasVocal: true, hasMaster: false,
    master: { exists: true, version: 2, source: "audio_versions", createdAt: "2026-12-31T00:00:00Z", durationMs: 180000 },
    analysis: ["integrated_lufs=-10.8", "true_peak_db=-1.1"],
    tracks: [
      { id: "beat", label: "Beat", kind: "beat", hasAudio: true },
      { id: "t1", label: "Lead verse", kind: "vocal", role: "lead", hasAudio: true, takeCount: 3, selectedTakeCount: 1, clipStartMs: 10000, clipEndMs: 40000 },
      { id: "t2", label: "Chorus harmony", kind: "vocal", role: "harmony", hasAudio: true, takeCount: 1, clipStartMs: 45000, clipEndMs: 70000 },
    ],
    sections: [
      { id: "s1", label: "Verse", type: "verse", startMs: 10000, endMs: 40000 },
      { id: "s2", label: "Chorus", type: "chorus", startMs: 45000, endMs: 70000 },
    ],
    listening: { status: "heard", summary: "Hook lifts modestly; harmonies audible; gap before chorus.", model: "google/gemini-3.8-flash", target: "produced master v2, Verse+Chorus excerpt", heardAt: "2026-12-31T01:00:00Z" },
  });
  check("master row beats hasMaster=false inference", heard.hasMaster && heard.stage === "produced" && heard.master.exists);
  const sum = summarizeContextForPrompt(heard);
  check("prompt summary: master EXISTS + analysis + layers + gaps + listening",
    /Produced master: EXISTS v2/.test(sum) && sum.includes("integrated_lufs=-10.8") &&
    /harmonies 1/.test(sum) && /no vocal clip/.test(sum) && /AP HAS LISTENED/.test(sum) && /Verse 0:10–0:40/.test(sum), sum);
  const prompt = buildChatSystemPrompt(heard);
  check("system prompt: no can't-hear instruction, hearing rule present",
    !/you cannot hear/i.test(prompt) && /NEVER say you can't hear/.test(prompt));
  check("sanitize: master denial replaced",
    /produced master/i.test(sanitizeReplyAgainstContext("You don't have a produced master yet. Record first.", heard)) &&
    !/don't have/.test(sanitizeReplyAgainstContext("You don't have a produced master yet.", heard)));
  check("sanitize: can't-hear replaced when heard",
    !/can't hear/i.test(sanitizeReplyAgainstContext("I can't hear it from chat, so I can't say what's missing.", heard)));
  const routed = routeChatMessage("What's missing?", heard, {});
  check("what's missing + heard -> model with evidence, not checklist", "needsModel" in routed && routed.needsModel === true);
  check("needsListening detects sound questions, not commands",
    needsListening("What's missing?") && needsListening("How does the chorus sound?") &&
    needsListening("Is my hook strong?") && !needsListening("Make the chorus bigger") && !needsListening("Export WAV"));
  const windows = pickExcerptWindows(heard.sections, 180000, 90);
  check("excerpt windows verse+chorus capped", windows.length === 2 && windows[0].label === "Verse" && windows[1].label === "Chorus");
  // synthetic stereo PCM16 wav 2s @44.1k -> excerpt mono 16k
  const frames = 88200; const data = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) { const v = Math.round(Math.sin(i / 50) * 12000); data.writeInt16LE(v, i * 4); data.writeInt16LE(v, i * 4 + 2); }
  const hdr = Buffer.alloc(44);
  hdr.write("RIFF", 0, "ascii"); hdr.writeUInt32LE(36 + data.length, 4); hdr.write("WAVEfmt ", 8, "ascii");
  hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(2, 22); hdr.writeUInt32LE(44100, 24);
  hdr.writeUInt32LE(44100 * 4, 28); hdr.writeUInt16LE(4, 32); hdr.writeUInt16LE(16, 34); hdr.write("data", 36, "ascii");
  hdr.writeUInt32LE(data.length, 40);
  const wav = Buffer.concat([hdr, data]);
  const excerpt = buildExcerptWav(wav, [{ startMs: 0, endMs: 1000, label: "a" }, { startMs: 1000, endMs: 2000, label: "b" }]);
  check("excerpt wav built 16k mono ~2.8s", !!excerpt && Math.abs((wavDurationMs(excerpt) ?? 0) - 2800) < 200, String(excerpt && wavDurationMs(excerpt)));
  check("cache key stable per master version, changes with version",
    listeningCacheKey({ audioPath: "m.wav", version: 2, createdAt: "t", model: "x" }) ===
      listeningCacheKey({ audioPath: "m.wav", version: 2, createdAt: "t", model: "x" }) &&
    listeningCacheKey({ audioPath: "m.wav", version: 3, createdAt: "t", model: "x" }) !==
      listeningCacheKey({ audioPath: "m.wav", version: 2, createdAt: "t", model: "x" }));
}

// —— Vocal inventory: clip-referenced unselected takes count (2026-12-31) ——
{
  check("recordings selects never name placement_start_ms (metadata, not a column)",
    RECORDING_SELECT_CANDIDATES.every((c) => !c.includes("placement_start_ms")));
  const tasks = [
    { id: "lead", status: "complete", active: true, start_ms: 10000, end_ms: 98000,
      metadata: { console_clips: [
        { recording_id: "r1", start_ms: 10000, end_ms: 40000 },
        { recording_id: "r2", start_ms: 45000, end_ms: 98000 },
      ] } },
    { id: "chorus", status: "pending", active: true, start_ms: 31000, end_ms: 70000, metadata: {} },
    { id: "old", status: "skipped", active: false, start_ms: 0, end_ms: 20000, metadata: {} },
  ];
  const recs = [
    // Clip takes deselected by WAV repair, odd status: still recorded audio.
    { id: "r1", task_id: "lead", audio_path: "users/u/lead1.wav", is_selected: false, status: "uploaded", metadata: { placement_start_ms: 10000 } },
    { id: "r2", task_id: "lead", audio_path: "users/u/lead2.wav", is_selected: false, status: "processing", metadata: {} },
    { id: "r3", task_id: "chorus", audio_path: null, original_audio_path: "users/u/chorus.wav", is_selected: true, status: "ready", metadata: {} },
    { id: "r4", task_id: "old", audio_path: "users/u/old.wav", is_selected: false, status: "ready", metadata: {} },
    { id: "r5", task_id: "ghost-task", audio_path: "users/u/orphan.wav", is_selected: false, status: "ready", metadata: {} },
    { id: "r6", task_id: "chorus", audio_path: null, is_selected: false, status: "failed", metadata: {} },
  ];
  const inv = buildVocalInventory(tasks, recs);
  check("inventory counts unselected clip takes + inactive + orphan, skips pathless",
    inv.totalTakes === 5 && inv.selectedTakes === 1 && inv.orphanTakes === 1 && inv.hasVocal,
    JSON.stringify({ t: inv.totalTakes, s: inv.selectedTakes, o: inv.orphanTakes }));
  check("inventory lead track: 2 takes, 2 resolved clips, span 0:10-1:38",
    inv.byTask.get("lead")?.takeCount === 2 && inv.byTask.get("lead")?.resolvedClipCount === 2 &&
    inv.byTask.get("lead")?.clipReferencedTakeCount === 2 &&
    inv.byTask.get("lead")?.clipStartMs === 10000 && inv.byTask.get("lead")?.clipEndMs === 98000);
  check("inventory inactive task with audio still hasAudio",
    inv.byTask.get("old")?.hasAudio === true && inv.tracksWithAudio === 3);
  check("clipReferencedRecordingIds collects clip takes",
    clipReferencedRecordingIds(tasks).join(",") === "r1,r2");
  const ctx = buildChatContext({
    projectId: "p3", title: "Emotional R&B", hasBeat: true, hasVocal: false, hasMaster: false,
    vocalInventory: { totalTakes: inv.totalTakes, selectedTakes: inv.selectedTakes, totalClips: inv.totalClips,
      resolvedClips: inv.resolvedClips, clipReferencedTakes: inv.clipReferencedTakes,
      tracksWithAudio: inv.tracksWithAudio, orphanTakes: inv.orphanTakes },
    tracks: [{ id: "lead", label: "Lead", kind: "vocal", role: "lead", hasAudio: true, takeCount: 2, clipCount: 2, clipStartMs: 10000, clipEndMs: 98000 }],
  });
  check("inventory beats hasVocal=false: stage vocal_recorded, summary says HAS recorded",
    ctx.hasVocal && ctx.stage === "vocal_recorded" &&
    /5 take\(s\) with audio/.test(summarizeContextForPrompt(ctx)) &&
    /HAS recorded/.test(summarizeContextForPrompt(ctx)));
  const denied = sanitizeReplyAgainstContext(
    "Your vocal tracks have clips laid out, but no audio or takes on any of them. Record the lead first. Then we produce.",
    ctx);
  check("sanitize: no-takes / record-lead-first replaced with inventory fact",
    !/no audio|record the lead first/i.test(denied) && /5 recorded take/.test(denied), denied);
  const routed = routeChatMessage("What's missing?", ctx, {});
  check("what's missing with takes -> not record-your-voice canned reply",
    !("plan" in routed && /record the lead first/i.test(routed.plan?.reply || "")));
}

// —— Opinion vs command precedence (2026-12-31 beat transcript) ——
{
  const ctx = ctxFor("produced");
  const opinion = routeChatMessage("@beat what do you think about the beat ??", ctx);
  check("beat opinion -> model assessment, never direction action",
    "needsModel" in opinion && opinion.category === "beat" && opinion.assessmentOnly === true &&
    /groove/.test(opinion.hint) && /actions MUST be \[\]/.test(opinion.hint),
    "needsModel" in opinion ? opinion.hint.slice(0, 80) : opinion.plan.reply);
  check("opinion variants detected + listening",
    isOpinionQuestion("what do you think about the beat?") &&
    isOpinionQuestion("Does the beat fit the lyrics?") &&
    isOpinionQuestion("Is the beat good?") &&
    isOpinionQuestion("Your thoughts on the groove?") &&
    isOpinionQuestion("@beat what do you think?") &&
    needsListening("@beat what do you think about the beat ??") &&
    needsListening("Does the beat fit this R&B vibe?"));
  check("commands in question clothing stay commands",
    !isOpinionQuestion("Can you make the beat slap?") &&
    !isAssessmentQuestion("Can you make the beat slap?") &&
    !needsListening("Make the chorus bigger") &&
    !isAssessmentQuestion("Make it slap"));
  const slap = routeChatMessage("Make it slap", ctx);
  check("explicit feel command still acts (direction/tweak)",
    "plan" in slap && slap.plan.actions.length > 0);
  const thin = routeChatMessage("It is too thin", ctx);
  check("real 'thin' still fills out (word-boundary fix keeps intent)",
    "plan" in thin && thin.plan.actions.some((a) => a.kind === "direction"));
  const thinkThin = routeChatMessage("I think the chorus is thin, what do you think?", ctx);
  check("assessment wins over feel words inside the question",
    "needsModel" in thinkThin && thinkThin.assessmentOnly === true);
  const proposed = routeChatMessage("What do you think about making the chorus bigger?", ctx);
  check("opinion about proposed change creates no direction",
    "needsModel" in proposed && proposed.assessmentOnly === true);
  const advice = routeChatMessage("Should I make the chorus bigger?", ctx);
  check("advice question 'should I...' is assessment, not a tweak",
    "needsModel" in advice && advice.assessmentOnly === true);
  const mixed = routeChatMessage("What do you think about the beat? Then make it slap", ctx);
  check("opinion + explicit change clause: change was asked, command lane",
    !("needsModel" in mixed && mixed.assessmentOnly === true));
  // Model cannot smuggle a direction into an assessment turn.
  const smuggled = parseModelPlan(JSON.stringify({
    outcome: "execute", category: "beat",
    reply: "Groove is sweet, drums knock. I'll fill it out with layers.",
    actions: [{ kind: "direction", direction: { layers: { harmonies: 0.45 } }, label: "Production direction" }],
    suggestions: ["Make the chorus bigger"], lastTarget: "beat",
  }), ctx, { assessmentOnly: true });
  check("assessmentOnly strips model actions, outcome coach",
    !!smuggled && smuggled.actions.length === 0 && smuggled.outcome === "coach" && !smuggled.needsConfirmation);
  const prompt = buildChatSystemPrompt(ctx);
  check("system prompt: opinion = judgement, actions []",
    /Opinion\/assessment questions/.test(prompt) && /actions MUST be \[\]/.test(prompt));
  const userPrompt = buildChatUserPrompt("@beat what do you think about the beat ??", [], ctx, null,
    "ASSESSMENT ONLY hint");
  check("router hint reaches model user prompt", userPrompt.includes("Router intent: ASSESSMENT ONLY hint"));
  const fb = fallbackPlan("@beat what do you think about the beat ??", ctx);
  check("fallback beat opinion: honest, no action, no fake verdict",
    fb.actions.length === 0 && fb.category === "beat" && /won't fake a verdict/.test(fb.reply) &&
    /Nothing has been changed/.test(fb.reply), fb.reply);
  const withLyrics = buildChatContext({
    projectId: "p4", title: "Emotional R&B", genre: "R&B", mood: "emotional",
    hasBeat: true, lyrics: "E no dey sweet like before, my heart dey crave your touch again",
  });
  check("lyrics excerpt in context summary for beat-fit judgement",
    withLyrics.lyricsPresent && /crave your touch/.test(summarizeContextForPrompt(withLyrics)));
}

// — Producer voice (majnun 2027-01-01): real producer on the device —
{
  const ctx = buildChatContext({
    projectId: "pv", title: "Emotional R&B", genre: "R&B", mood: "emotional",
    hasBeat: true, hasVocal: true, hasMaster: true, downloadUnlocked: true,
    tracks: [
      { id: "beat1", label: "Beat", kind: "beat", hasAudio: true },
      { id: "lead1", label: "Lead", kind: "vocal", role: "lead", hasAudio: true, takeCount: 3, selectedTakeCount: 1, clipCount: 4 },
    ],
    vocalInventory: { totalTakes: 3, selectedTakes: 1, totalClips: 4, resolvedClips: 4, clipReferencedTakes: 3, tracksWithAudio: 1, orphanTakes: 0 },
    listening: { status: "heard", summary: "Chorus lifts a little, lead sits under the piano in the verse.", model: "m", target: "produced master", heardAt: null },
  });
  const prompt = buildChatSystemPrompt(ctx);
  check("persona: producer in the room, taste, one move, no UI narration",
    /producer in the room/.test(AP_PERSONA) && /One clear next move/.test(prompt) &&
    /Never narrate the interface/.test(prompt) && /Mirror their language/.test(prompt));
  check("pidgin detection mirrors artist language",
    speaksPidgin("E no dey sweet like before abeg") && !speaksPidgin("Make the chorus bigger please"));
  check("pidgin mirror instruction reaches user prompt",
    /light, natural Pidgin/.test(buildChatUserPrompt("e no dey sweet abeg", [], ctx)));
  for (const q of ["Why is the vocals sitting below the beat", "what 's missing in this song ?", "Is it ready to release?", "What do I do next?"]) {
    const r = routeChatMessage(q, ctx);
    check(`judgement to model, no canned checklist: ${q}`, "needsModel" in r && r.assessmentOnly === true);
  }
  for (const cmd of ["Make the chorus bigger", "Make it slap", "Guide me on harmonies", "Mute the beat"]) {
    const r = routeChatMessage(cmd, ctx);
    check(`producer confirmation, no receipt language: ${cmd}`,
      "plan" in r && !BANNED_VOICE.test(r.plan.reply), "plan" in r ? r.plan.reply : "needsModel");
  }
  const greet = routeChatMessage("How far", ctx);
  check("greeting knows the song state", "plan" in greet && /don produce/.test(greet.plan.reply));
  check("fallback speaks producer, no system talk",
    !BANNED_VOICE.test(fallbackPlan("produce it", ctx).reply) &&
    !BANNED_VOICE.test(fallbackPlan("write me a hook", ctx).reply));
}

console.log(`\n${pass} passed, ${fails} failed`);
if (fails > 0) process.exit(1);
