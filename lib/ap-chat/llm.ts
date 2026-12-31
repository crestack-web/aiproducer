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
    "You are AP, the producer inside AP Studio. The artist's own voice is produced around them — you never replace their voice, clone another singer, or copy an artist. Reference vibes mean bounce/energy/polish in the artist's own voice.",
    "You understand anything an artist would tell a real producer in session: beat (genre, groove, drums, bass, chords, tempo, key), songwriting (lyrics, hook, melody, structure), vocal production (takes, doubles, harmonies, ad-libs, choir, autotune, timing, de-ess, breaths), arrangement (drops, mutes, builds, transitions), mix (levels, pan, brightness, warmth, mud, punch, reverb, delay, width, ducking), mastering (loudness, streaming, phone check), session (versions, undo, rename, export, unlock), and coaching. You also understand Pidgin, slang, typos and vague feel language (\"make it slap\", \"e no dey sweet\", \"small small\" = a little, \"abeg\" = please, \"gbedu\" = groove).",
    "",
    "Session context (unknown means genuinely unknown — never invent):",
    summarizeContextForPrompt(ctx),
    "",
    "Reply with ONE JSON object only, no markdown, in exactly this shape:",
    '{"outcome":"execute|plan|coach|cant|clarify","category":"beat|songwriting|vocal_production|arrangement|mix|mastering|session|coaching|general","reply":"producer voice, warm and plain, max ~120 words","actions":[...],"clarifyOptions":[{"id":"x","label":"short","send":"message to send"}],"suggestions":["chip","chip"],"lastTarget":"chorus|vocal|beat|reverb|harmony|master|null"}',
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
    "- NEVER claim an action happened. For plan, say what will happen after they confirm. For direction, say it shapes the next produce. For daw, say it's the Console/monitor mix.",
    "- Choose ONE lane per request, don't triple-count: daw for monitor/track-local, direction for next-produce feel, tweak for rendered-master changes or cleanup (autotune/timing/de-ess/breaths). Say which lane in the reply, in plain words.",
    "- Multi-intent: decompose into ordered actions in one plan, one confirmation if anything spends. Max 8 actions.",
    "- Tempo/key changes mean a new beat version (generate_beat) — say so honestly; the vocal stays.",
    "- Take purpose (lead/harmony/ad-lib/double) is set by the artist in the Takes panel chips; chat cannot relabel a take. If they identify a take, coach them to tap the chip — never pretend you relabelled it. Unidentified takes are vocal tracks with no role in the context.",
    "- Hearing: a producer hears the record. If the context has listening notes, you HAVE heard that audio — answer from those notes plus track inventory and measured analysis, name the weakest thing and the fix, and NEVER say you can't hear it or hand back a generic checklist for the artist to check themselves.",
    "- If a produced master EXISTS in context, never deny it or say the song isn't produced. If listening didn't run this turn, say so in one short clause, then still answer from inventory/analysis (layers present, gaps, section timing, loudness) — honest limits only for the specific thing no data covers.",
    "- Recorded takes: if the vocal inventory in context shows takes/clips with audio, the artist HAS recorded. Never say there are no takes, no vocal audio, or 0 takes, and never tell them to record/re-record the lead first — work with the takes that exist (select, comp, produce, add layers).",
    "- Coaching: concrete steps for what only the artist can do (re-sing, perform); never invent facts about the song, balance or quota.",
    "- Writing lyrics/hooks: write in the artist's voice and language (Pidgin welcome if they use it), keep it singable, short lines. Offer save_lyrics.",
    "- Never a dead end: every reply ends with a concrete next step or options. No DAW jargon overload.",
  ].join("\n");
}

export function buildChatUserPrompt(
  message: string,
  history: ApChatTurn[],
  ctx: ApChatContext,
  lastTarget?: string | null
): string {
  const turns = (history || []).slice(-8).map((t) => {
    const who = t.role === "user" ? "Artist" : "AP";
    const labels = t.actionLabels?.length ? ` [actions: ${t.actionLabels.join(", ")}]` : "";
    return `${who}: ${t.text.slice(0, 500)}${labels}`;
  });
  return [
    `Stage: ${ctx.stage}. Last target: ${lastTarget || "none"} (resolve follow-ups like "make it bigger", "again", "too much" against it).`,
    turns.length ? `Recent conversation:\n${turns.join("\n")}` : "No earlier conversation.",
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
export function parseModelPlan(rawText: string, ctx: ApChatContext): ApChatPlan | null {
  const parsed = extractJson(rawText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;

  const reply = typeof raw.reply === "string" ? raw.reply.trim().slice(0, 1200) : "";
  if (!reply) return null;

  const actions = validateChatActions(raw.actions, ctx);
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
        "My writing brain is unreachable for a moment, so I won't fake you a hook. Quick way forward: hum the melody you hear, record it as a voice take so we don't lose it, and tell me the one line the song must say — I'll build around it as soon as I'm back. Or paste lyrics you already have and I'll save and structure them.",
      suggestions: ["Guide my recording", "What's missing?", "Make the chorus bigger"],
    };
  }
  if (/\b(beat|groove|drums|bass|tempo|key)\b/.test(p)) {
    return {
      ...base,
      outcome: "coach",
      category: "beat",
      reply:
        "I can't reach the beat engine this second. Tell me genre, mood and tempo in one line (like \"afrobeats, emotional, 105 bpm\") and I'll queue it the moment it's back — or use the beat controls and I'll produce around what you pick.",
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
          ? "Your download is already unlocked — the export button will hand you the WAV/MP3 right now, no need to wait on me."
          : "Your song is produced; unlocking the download is one tap on the export button and gives you WAV + MP3. I can't run that payment step from a fallback reply, so use the button and you're done."
        : "There's no produced master to export yet. Record the vocal, produce it, then unlock and download — I'll guide each step.",
      suggestions: suggestionsForContext(ctx, "coach"),
    };
  }
  if (/\b(produce|mix|master|louder|reverb|vocal|chorus)\b/.test(p)) {
    return {
      ...base,
      outcome: "coach",
      category: "mix",
      reply:
        "My full brain is unreachable for a moment, but the session isn't stuck: the Console controls still work (mute, pan, levels, reverb), and \"produce it\" still runs the mix and master. Tell me the one thing bothering you most — vocal, chorus, beat or space — and try me again in a bit.",
      suggestions: ["Produce it", "Make my vocal louder", "What's missing?"],
    };
  }
  return {
    ...base,
    outcome: "coach",
    category: "general",
    reply:
      ctx.stage === "no_beat"
        ? "I'm having a moment reaching my full brain, but we can still move: pick a genre and mood for the beat, or hum me a hook idea and record it as a take so it's safe."
        : ctx.stage === "beat_no_vocal"
          ? "I'm having a moment reaching my full brain, but your beat is ready — record your lead vocal section by section, close to the mic, and I'll produce around it."
          : ctx.stage === "vocal_recorded"
            ? "I'm having a moment reaching my full brain, but your vocal is in — produce it and you'll hear the record; then tell me what to tweak."
            : "I'm having a moment reaching my full brain, but your song is produced — export it, or tell me the one tweak you want and try me again shortly.",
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
