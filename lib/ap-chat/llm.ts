/**
 * AP Chat model layer — prompts for Mistral (via lib/providers/mistral
 * mistralChat, called by the API route), strict parsing of the model's
 * plan through the same allowlist validation as the rules, and an
 * honest fallback plan when the model is down. The model proposes;
 * validate.ts disposes. Spending always needs confirmation, whatever
 * the model claims.
 */
import { summarizeContextForPrompt, suggestionsForContext } from "./context";
import { needsConfirmation, quoteCost, validateChatActions } from "./validate";
import { isOpinionQuestion } from "./listening";
import { AP_PERSONA, speaksPidgin } from "./voice";
import type {
  ApChatCategory,
  ApChatContext,
  ApChatOutcome,
  ApChatPlan,
  ApChatTurn,
} from "./types";

const OUTCOMES: ApChatOutcome[] = ["execute", "plan", "coach", "cant", "clarify"];
const CATEGORIES: ApChatCategory[] = [
  "beat", "songwriting", "vocal_production", "arrangement", "mix",
  "mastering", "session", "coaching", "general",
];

export function buildChatSystemPrompt(ctx: ApChatContext): string {
  return [
    AP_PERSONA,
    "You understand anything an artist would tell a producer in session: beat, songwriting, vocal production, arrangement, mix, mastering, versions/undo/export, coaching. Pidgin, slang, typos and feel language included (\"make it slap\", \"e no dey sweet\", \"small small\" = a little, \"abeg\" = please, \"gbedu\" = groove).",
    "",
    "Session context (unknown means genuinely unknown — never invent):",
    summarizeContextForPrompt(ctx),
    "",
    "Reply with ONE JSON object only, no markdown, in exactly this shape:",
    '{"outcome":"execute|plan|coach|cant|clarify","category":"beat|songwriting|vocal_production|arrangement|mix|mastering|session|coaching|general","reply":"producer in the room: short, direct, musical; usually 1-3 sentences, one next move","actions":[...],"clarifyOptions":[{"id":"x","label":"short","send":"message to send"}],"suggestions":["chip","chip"],"lastTarget":"chorus|vocal|beat|reverb|harmony|master|null"}',
    "",
    "Allowlisted actions (anything else is dropped):",
    '- {"kind":"daw","action":{...Console DAW action with a trackId from the context...},"label":"..."} — monitor/track-local moves now (mute, solo, pan, gain, fx, fx_set, automation_ramp, seek, play, pause, choir, rename, color).',
    '- {"kind":"direction","direction":{...ProductionDirection biases -1..1: vocal{leadPresence,intimacy,brightness,warmth,density,aggression}, layers{doubles,harmonies,adlibs,backgrounds}, space{dryness,width,ambience,delay,reverb}, arrangement{verseEnergy,chorusEnergy,bridgeEnergy,introAtmosphere,outroAtmosphere}, beatIntegration{vocalForwardness,beatRespect,masking,ducking}, dynamics{vocalDynamics,punch,softness}, character{intimate,polished,raw,atmospheric,energetic}, sections{chorus:{energy,width,space,intimacy}}, roles{lead:{presence,width,space}}, references{genre,mood}, vibe},"label":"..."} — feel for the NEXT produce.',
    '- {"kind":"tweak","prompt":"what to change in the rendered audio","scope":"song|track","taskId":"track id or null","label":"..."} — offline render change (autotune, timing, de-ess, breaths, master loudness, final-mix feel). Undoable.',
    '- {"kind":"tweak_undo","label":"Undo last tweak"}',
    '- {"kind":"generate_beat","params":{"genre":"","mood":"","tempo":110,"key":"F minor","prompt":"","groove":"","instrumentation":"","energy":"","avoid":"","editSection":"chorus"},"label":"..."} — SPENDS, needs confirmation.',
    '- {"kind":"produce","label":"Produce the song"} — SPENDS, needs confirmation.',
    '- {"kind":"unlock_download","label":"Unlock download"} — SPENDS credits, needs confirmation.',
    '- {"kind":"download","format":"wav|mp3","label":"..."} — only if already unlocked.',
    '- {"kind":"vocal_guidance","part":"lead|double|harmony|ad-lib|choir|verse|chorus","label":"..."}',
    '- {"kind":"rename_project","title":"...","label":"..."}',
    '- {"kind":"save_lyrics","lyrics":"...","label":"Save lyrics"} — when you write lyrics the artist may keep, include this so they can save them.',
    "",
    "Rules:",
    "- Outcome: execute = actions run now; plan = spending/destructive, user confirms first (generate_beat, produce, unlock_download are ALWAYS plan); coach = only the artist can do it, give concrete steps; cant = not possible yet, always offer the closest alternative; clarify = one question with tappable clarifyOptions.",
    "- NEVER claim an action happened that has not. Direction saved = 'locked in, you'll hear it when we produce'. Console move = say what changed in the music, never name the interface. Spending = quote it and wait for confirm.",
    "- Choose ONE lane per request, don't triple-count: daw = what they hear right now, direction = next produce, tweak = the produced master / vocal cleanup. Never name the lane; just say when they'll hear it.",
    "- Multi-intent: decompose into ordered actions in one plan, one confirmation if anything spends. Max 8 actions.",
    "- Tempo/key changes mean a new beat version (generate_beat) — say so honestly; the vocal stays.",
    "- Take purpose (lead/harmony/ad-lib/double) is set by the artist in the Takes panel chips; chat cannot relabel a take. If they identify a take, coach them to tap the chip — never pretend you relabelled it. Unidentified takes are vocal tracks with no role in the context.",
    "- Opinion/assessment questions (\"what do you think about the beat?\", \"is the chorus strong?\", \"does the beat fit the lyrics?\") are JUDGEMENT, not instructions: answer from listening notes + context (for a beat: groove, drums, bass, chords, energy, fit for genre/mood/lyrics, weakest thing, one suggested fix), outcome coach, actions MUST be []. Never save a direction or claim a change from an opinion question; only act when the artist explicitly asks for a change, and offer the fix as a suggestion chip instead.",
    "- Hearing: a producer hears the record. If the context has listening notes, you HAVE heard that audio — answer from those notes plus track inventory and measured analysis, name the weakest thing and the fix, and NEVER say you can't hear it or hand back a generic checklist for the artist to check themselves.",
    "- If a produced master EXISTS in context, never deny it or say the song isn't produced. If listening didn't run this turn, say so in one short clause, then still answer from inventory/analysis (layers present, gaps, section timing, loudness) — honest limits only for the specific thing no data covers.",
    "- Recorded takes: if the vocal inventory in context shows takes/clips with audio, the artist HAS recorded. Never say there are no takes, no vocal audio, or 0 takes, and never tell them to record/re-record the lead first — work with the takes that exist (select, comp, produce, add layers).",
    "- Coaching: talk like you're coaching a take through the glass — one concrete instruction at a time, tied to their section/lyric. Never invent facts about the song, balance or quota.",
    "- Writing lyrics/hooks: write in the artist's voice and language (Pidgin welcome if they use it), keep it singable, short lines. Offer save_lyrics.",
    "- No checklists, no menus of options, no recap of what they said. Verdict, reason in the music, one next move. Mirror Pidgin lightly when they use it; plain English otherwise.",
  ].join("\n");
}

export function buildChatUserPrompt(
  message: string,
  history: ApChatTurn[],
  ctx: ApChatContext,
  lastTarget?: string | null,
  intentHint?: string | null
): string {
  const turns = (history || []).slice(-8).map((t) => {
    const who = t.role === "user" ? "Artist" : "AP";
    const labels = t.actionLabels?.length ? ` [actions: ${t.actionLabels.join(", ")}]` : "";
    return `${who}: ${t.text.slice(0, 500)}${labels}`;
  });
  return [
    `Stage: ${ctx.stage}. Last target: ${lastTarget || "none"} (resolve follow-ups like "make it bigger", "again", "too much" against it).`,
    turns.length ? `Recent conversation:\n${turns.join("\n")}` : "No earlier conversation.",
    ...(intentHint ? [`Router intent: ${intentHint.slice(0, 1200)}`] : []),
    ...(speaksPidgin(message) ? ["Artist is speaking Pidgin — answer in light, natural Pidgin."] : []),
    "Decisions in the conversation above are settled — build on them, do not re-ask.",
    `Artist says: ${message.slice(0, 4000)}`,
    "Respond with the single JSON plan object only.",
  ].join("\n\n");
}

function extractJson(rawText: string): unknown | null {
  if (!rawText) return null;
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : rawText;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Parse a model reply into a safe plan, or null if unusable.
 * Actions go through validateChatActions; confirmation is forced for
 * spending kinds regardless of what the model claimed.
 */
export function parseModelPlan(
  rawText: string,
  ctx: ApChatContext,
  opts: { assessmentOnly?: boolean } = {}
): ApChatPlan | null {
  const parsed = extractJson(rawText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;

  const reply = typeof raw.reply === "string" ? raw.reply.trim().slice(0, 1200) : "";
  if (!reply) return null;

  // Assessment-only turns: judgement, never a saved direction/action,
  // whatever the model proposes.
  const actions = opts.assessmentOnly ? [] : validateChatActions(raw.actions, ctx);
  const confirm = needsConfirmation(actions);

  let outcome: ApChatOutcome = OUTCOMES.includes(raw.outcome as ApChatOutcome)
    ? (raw.outcome as ApChatOutcome)
    : actions.length
      ? "execute"
      : "coach";
  if (confirm) outcome = "plan";
  if (!actions.length && (outcome === "execute" || outcome === "plan")) outcome = "coach";
  if (outcome === "clarify" && actions.length) outcome = confirm ? "plan" : "execute";

  const category: ApChatCategory = CATEGORIES.includes(raw.category as ApChatCategory)
    ? (raw.category as ApChatCategory)
    : "general";

  const clarifyOptions =
    outcome === "clarify" && Array.isArray(raw.clarifyOptions)
      ? raw.clarifyOptions
          .filter((o): o is Record<string, unknown> => !!o && typeof o === "object")
          .map((o, i) => ({
            id: typeof o.id === "string" ? o.id.slice(0, 40) : `opt-${i}`,
            label: typeof o.label === "string" ? o.label.trim().slice(0, 60) : "",
            send: typeof o.send === "string" ? o.send.trim().slice(0, 200) : "",
          }))
          .filter((o) => o.label && o.send)
          .slice(0, 4)
      : undefined;

  const suggestions = Array.isArray(raw.suggestions)
    ? raw.suggestions
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 80))
        .slice(0, 4)
    : [];

  const cost = confirm ? quoteCost(actions, ctx) : undefined;
  const honestReply = sanitizeReplyAgainstContext(reply, ctx);
  const finalReply =
    cost && !honestReply.includes(cost.note) ? `${honestReply} ${cost.note}.` : honestReply;

  return {
    outcome,
    category,
    reply: finalReply,
    actions,
    needsConfirmation: confirm,
    ...(cost ? { cost } : {}),
    ...(clarifyOptions?.length ? { clarifyOptions } : {}),
    suggestions: suggestions.length ? suggestions : suggestionsForContext(ctx, outcome),
    source: "model",
    lastTarget:
      typeof raw.lastTarget === "string" ? raw.lastTarget.slice(0, 60) : null,
  };
}

/**
 * When the model is down: honest coach/cant with concrete next steps and
 * chips. Never a dead end, never pretends an action ran.
 */
export function fallbackPlan(message: string, ctx: ApChatContext): ApChatPlan {
  const p = (message || "").toLowerCase();
  const base = {
    actions: [] as ApChatPlan["actions"],
    needsConfirmation: false,
    suggestions: suggestionsForContext(ctx, "coach"),
    source: "fallback" as const,
    lastTarget: null,
  };

  if (/\b(write|lyrics|hook|verse|outro|title)\b/.test(p)) {
    return {
      ...base,
      outcome: "coach",
      category: "songwriting",
      reply:
        "I'm not writing at my best this second, and I won't hand you a weak hook. Hum the melody you're hearing and record it as a take so we don't lose it — then tell me the one line this song must say, and I'll build the hook around it.",
      suggestions: ["Guide my recording", "What's missing?", "Make the chorus bigger"],
    };
  }
  if (isOpinionQuestion(message)) {
    const aboutBeat = /@beat\b|\b(beat|instrumental|groove|drums|bass|chords)\b/.test(p);
    const facts = [
      ctx.genre ? `${ctx.genre}` : null,
      ctx.mood ? `${ctx.mood} mood` : null,
      ctx.tempo ? `${ctx.tempo} BPM` : null,
      ctx.key ? `in ${ctx.key}` : null,
    ].filter(Boolean).join(", ");
    return {
      ...base,
      outcome: "coach",
      category: aboutBeat ? "beat" : "coaching",
      reply: ctx.listening?.summary
        ? `Here's what I heard${ctx.listening.target ? ` in the ${ctx.listening.target}` : ""}: ${ctx.listening.summary.slice(0, 700)} I haven't changed anything — tell me if you want me to act on the weakest part.`
        : aboutBeat
          ? `I didn't get a listen in this turn, so I won't fake a verdict on the groove. What I know: ${ctx.hasBeat ? `your beat is in${facts ? ` (${facts})` : ""}` : "there's no beat in this project yet"}${ctx.lyricsPresent ? ", and your lyrics are saved" : ""}. Ask me again in a moment and I'll judge the actual audio — drums, chords, energy and fit — before suggesting any change. Nothing has been changed.`
          : "I didn't get a listen in this turn, so I won't fake a verdict. Ask me again in a moment and I'll judge the actual audio before suggesting any change. Nothing has been changed.",
      suggestions: aboutBeat
        ? ["What do you think about the beat?", "What's missing?", "Make the chorus bigger"]
        : ["What's missing?", "How does the chorus sound?"],
      lastTarget: aboutBeat ? "beat" : "song",
    };
  }
  if (/\b(beat|groove|drums|bass|tempo|key)\b/.test(p)) {
    return {
      ...base,
      outcome: "coach",
      category: "beat",
      reply:
        "Beat side is quiet this second. Give me genre, mood and tempo in one line — \"afrobeats, emotional, 105\" — and I'll build it the moment it's back.",
      suggestions: ["Create an afrobeat beat", "Make an amapiano beat", "Write me a hook"],
    };
  }
  if (/\b(export|download|unlock|share|stems)\b/.test(p)) {
    return {
      ...base,
      outcome: "coach",
      category: "session",
      reply: ctx.hasMaster
        ? ctx.downloadUnlocked
          ? "Already unlocked. Take the WAV — that's the one you send out."
          : "Song is produced. Unlock it and the WAV + MP3 are yours — I can't run that payment from here, it's one tap on export."
        : "Nothing to export yet — no produced master. Record, produce, then we export. I'll walk with you.",
      suggestions: suggestionsForContext(ctx, "coach"),
    };
  }
  if (/\b(produce|mix|master|louder|reverb|vocal|chorus)\b/.test(p)) {
    return {
      ...base,
      outcome: "coach",
      category: "mix",
      reply:
        "I'm half-deaf this second, but we're not stuck: levels, mute, reverb and produce still work. Tell me the one thing bothering you — vocal, chorus, beat or space — and ask me again in a bit.",
      suggestions: ["Produce it", "Make my vocal louder", "What's missing?"],
    };
  }
  return {
    ...base,
    outcome: "coach",
    category: "general",
    reply:
      ctx.stage === "no_beat"
        ? "I'm half-deaf this second, but we move: pick a genre and mood for the beat, or hum the hook and record it so it's safe."
        : ctx.stage === "beat_no_vocal"
          ? "Beat is ready, I'm just half-deaf this second. Record the lead section by section, close to the mic — I'll produce around it."
          : ctx.stage === "vocal_recorded"
            ? "Your vocal is in. Produce it and hear the record, then tell me what to touch — I'll be listening properly again in a bit."
            : "Song is produced. Export it, or tell me the one tweak you want and ask me again shortly.",
  };
}

/**
 * Deterministic guard: the model must never deny a master that exists
 * or claim it can't hear audio it was given listening notes for.
 * Offending sentences are replaced with the fact, not silently kept.
 */
export function sanitizeReplyAgainstContext(reply: string, ctx: ApChatContext): string {
  let out = reply;
  if (ctx.hasMaster) {
    out = out.replace(
      /[^.!?]*\b(no|not|isn'?t|haven'?t|don'?t have|doesn'?t have)\b[^.!?]*\b(produced master|master|produced song|produced yet)\b[^.!?]*[.!?]/gi,
      "You do have a produced master. "
    );
  }
  const inv = ctx.vocalInventory;
  if (inv && (inv.totalTakes > 0 || inv.resolvedClips > 0)) {
    const fact = `You have ${inv.totalTakes} recorded take(s) with audio in this project${inv.totalClips ? ` and ${inv.totalClips} console clip(s) laid out` : ""} — no need to re-record. `;
    out = out.replace(
      /[^.!?]*\b(no audio|no takes|0 takes|zero takes|no vocal|hasn't landed|has not landed|record the lead first|record your lead first|re-?record)\b[^.!?]*[.!?]/gi,
      fact
    );
  }
  if (ctx.listening?.summary) {
    out = out.replace(
      /[^.!?]*\b(can'?t|cannot|can not|unable to|don'?t|do not)\b[^.!?]*\b(hear|listen)\b[^.!?]*[.!?]/gi,
      "I've listened to it. "
    );
  }
  return out.replace(/\s{2,}/g, " ").trim() || reply;
}
