/**
 * AP Chat rule router — the fast path. Understands producer language
 * (including Pidgin, slang and typos) and turns it into an honest plan:
 * execute / plan+confirm / coach / cant-with-alternative / clarify.
 * Anything genuinely creative or open-ended returns needsModel instead
 * of guessing. Never a dead "I don't understand" for a producer request,
 * and never claims an action happened when it has not.
 */
import { parseConsoleCommands, type DawAction } from "@/lib/ap-engine/console-commands";
import { parseProductionDirection } from "@/lib/ap-engine/direction/parse";
import type { ProductionDirection } from "@/lib/ap-engine/direction/types";
import { detectPastedLyrics, suggestionsForContext } from "./context";
import { needsConfirmation, quoteCost, validateChatActions } from "./validate";
import type {
  ApChatAction,
  ApChatCategory,
  ApChatClarifyOption,
  ApChatContext,
  ApChatOutcome,
  ApChatPlan,
  BeatActionParams,
} from "./types";

export type RouteResult =
  | { plan: ApChatPlan }
  | { needsModel: true; category: ApChatCategory; hint: string };

export type RouteOptions = { lastTarget?: string | null };

/** Pidgin / slang / typo normalization. Order matters: phrases first. */
export function normalizeForRouting(message: string): string {
  let p = ` ${(message || "").toLowerCase().trim()} `;
  const subs: [RegExp, string][] = [
    [/\be no dey\b/g, "it is not"],
    [/\bno dey\b/g, "is not"],
    [/\be dey\b/g, "it is"],
    [/\bmake am\b/g, "make it"],
    [/\bmake e\b/g, "make it"],
    [/\bput am\b/g, "add it"],
    [/\bsmall small\b/g, "a little"],
    [/\bno too much\b/g, "not too much"],
    [/\btoo much abeg\b/g, "too much please"],
    [/\babeg\b/g, "please"],
    [/\bwahala\b/g, "problem"],
    [/\bgbedu\b/g, "groove"],
    [/\bwetin\b/g, "what"],
    [/\bcomot\b/g, "remove"],
    [/\bna so\b/g, "like that"],
    [/\bsharp sharp\b/g, "quickly"],
    [/\bwell well\b/g, "very well"],
    [/\be no full\b/g, "it is too empty"],
    [/\bno full\b/g, "too empty"],
    [/\bdey\b/g, "is"],
    // typos / variants
    [/\breverv\b|\breveb\b|\brevrb\b/g, "reverb"],
    [/\bchoruss\b|\bchoris\b/g, "chorus"],
    [/\bvokals?\b|\bvoclas?\b/g, "vocals"],
    [/\bauto[- ]?tune\b|\bautotun\b|\bauto tune\b/g, "autotune"],
    [/\bharmoy\b|\bharmonie\b|\bharmnies\b/g, "harmony"],
    [/\bad[- ]?libs?\b/g, "ad-libs"],
    [/\bmastr\b|\bmasterd\b/g, "master"],
    [/\blouderr\b/g, "louder"],
    [/\bdrumz\b/g, "drums"],
    [/\blyircs\b|\blyricz\b/g, "lyrics"],
    [/\bhookk\b/g, "hook"],
    [/\bbeet\b/g, "beat"],
    [/\bprodcue\b|\bproduse\b/g, "produce"],
    [/\bchorus\b(?=\s+(effect|fx)\b)/g, "chorus"],
  ];
  for (const [re, to] of subs) p = p.replace(re, to);
  return p.replace(/\s+/g, " ").trim();
}

type PlanInit = {
  outcome: ApChatOutcome;
  category: ApChatCategory;
  reply: string;
  actions?: ApChatAction[];
  clarifyOptions?: ApChatClarifyOption[];
  suggestions?: string[];
  lastTarget?: string | null;
  appendCost?: boolean;
};

function makePlan(ctx: ApChatContext, init: PlanInit): ApChatPlan {
  const actions = validateChatActions(init.actions || [], ctx);
  const confirm = needsConfirmation(actions);
  let outcome = init.outcome;
  if (confirm && outcome === "execute") outcome = "plan";
  if (!actions.length && (outcome === "execute" || outcome === "plan")) outcome = "coach";
  const cost = confirm ? quoteCost(actions, ctx) : undefined;
  let reply = init.reply.trim();
  if (cost && init.appendCost !== false && !reply.includes(cost.note)) {
    reply = `${reply} ${cost.note}.`;
  }
  return {
    outcome,
    category: init.category,
    reply,
    actions,
    needsConfirmation: confirm,
    ...(cost ? { cost } : {}),
    ...(init.clarifyOptions?.length ? { clarifyOptions: init.clarifyOptions.slice(0, 4) } : {}),
    suggestions: (init.suggestions?.length
      ? init.suggestions
      : suggestionsForContext(ctx, outcome)
    ).slice(0, 4),
    source: "rules",
    lastTarget: init.lastTarget ?? null,
  };
}

function needsModel(category: ApChatCategory, hint: string): RouteResult {
  return { needsModel: true, category, hint };
}

const ARTISTS = [
  "burna boy", "burna", "wizkid", "asake", "davido", "tems", "rema", "ayra starr",
  "omah lay", "fireboy", "tyla", "drake", "the weeknd", "weeknd", "olamide",
  "kizz daniel", "joeboy", "ckay", "ruger", "shallipopi", "odumodublvck",
];

function mentionedArtist(p: string): string | null {
  for (const a of ARTISTS) if (new RegExp(`\\b${a}\\b`).test(p)) return a;
  return null;
}

const GENRES: [RegExp, string][] = [
  [/\bamapiano\b/, "Amapiano"],
  [/\bafro ?soul\b/, "Afro Soul"],
  [/\bafro ?beats?\b|\bafrobeat\b/, "Afrobeats"],
  [/\br ?& ?b\b|\brnb\b/, "R&B"],
  [/\bgospel\b/, "Gospel"],
  [/\bhip ?hop\b/, "Hip Hop"],
  [/\btrap\b/, "Trap"],
  [/\bdrill\b/, "Drill"],
  [/\bdancehall\b/, "Dancehall"],
  [/\breggae\b/, "Reggae"],
  [/\balte\b/, "Alte"],
  [/\bhighlife\b/, "Highlife"],
  [/\bhouse\b/, "House"],
  [/\blo-?fi\b/, "Lo-fi"],
  [/\bfunk\b/, "Funk"],
  [/\bjazz\b/, "Jazz"],
  [/\bsoul\b/, "Soul"],
  [/\bpop\b/, "Pop"],
];

function extractBeatParams(
  p: string,
  original: string,
  ctx: ApChatContext
): BeatActionParams {
  const params: BeatActionParams = {};
  for (const [re, genre] of GENRES) {
    if (re.test(p)) {
      params.genre = genre;
      break;
    }
  }
  const moods = ["emotional", "happy", "dark", "romantic", "energetic", "chill", "sad", "uplifting", "party", "dreamy", "aggressive", "sweet"];
  const mood = moods.find((m) => new RegExp(`\\b${m}\\b`).test(p));
  if (mood) params.mood = mood === "sweet" ? "uplifting" : mood;

  const bpm = p.match(/\b(\d{2,3})\s*bpm\b/);
  if (bpm) params.tempo = parseInt(bpm[1], 10);
  else if (/\bfaster|speed (it )?up|quicker\b/.test(p) && ctx.tempo)
    params.tempo = ctx.tempo + 10;
  else if (/\bslower|slow (it )?down\b/.test(p) && ctx.tempo)
    params.tempo = ctx.tempo - 10;

  const key = original.match(/\b([A-G](?:#|b)?)\s*(major|minor|maj|min)\b/i);
  if (key) {
    const kind = /^min/i.test(key[2]) ? "minor" : "major";
    params.key = `${key[1].toUpperCase()} ${kind}`;
  }

  const grooveBits: string[] = [];
  if (/\bbounce|bouncy\b/.test(p)) grooveBits.push("bouncy groove");
  if (/\bgroove|scatter party\b/.test(p)) grooveBits.push("party groove");
  if (/\bswing\b/.test(p)) grooveBits.push("swung drums");
  if (grooveBits.length) params.groove = grooveBits.join(", ").slice(0, 60);

  const inst: string[] = [];
  if (/\blog drums?\b/.test(p)) inst.push("log drums");
  if (/\b(more|heavier|harder|bigger) drums?\b|\bdrums? (harder|heavier|bigger)\b/.test(p))
    inst.push("heavier drums");
  if (/\b(less|lighter|softer) drums?\b/.test(p)) inst.push("lighter drums");
  if (/\b(more|heavier|deeper) bass\b/.test(p)) inst.push("heavier bass");
  if (/\b(less|lighter|softer) bass\b|\bbass is too much\b|\bbass too (much|loud|heavy)\b/.test(p))
    inst.push("lighter bass");
  if (/\bpiano\b/.test(p)) inst.push("piano chords");
  if (/\bguitar\b/.test(p)) inst.push("guitar");
  if (/\bsax\b/.test(p)) inst.push("saxophone");
  if (/\bchords?\b/.test(p) && !inst.some((i) => i.includes("chords")))
    inst.push("rich chords");
  if (inst.length) params.instrumentation = inst.join(", ").slice(0, 120);

  if (/\bhigh energy|party|scatter\b/.test(p)) params.energy = "high";
  else if (/\bchill|soft|gentle|low energy\b/.test(p)) params.energy = "low";

  const avoid = p.match(/\b(?:no|without|avoid|remove) (piano|guitar|sax|drums|bass|synth|strings)\b/);
  if (avoid) params.avoid = avoid[1];

  const section = p.match(/\b(intro|verse|pre[- ]?chorus|chorus|bridge|outro)\b/);
  if (section && /\b(rework|redo|change|remake|edit)\b/.test(p))
    params.editSection = section[1].replace(/[-\s]+/g, "_");

  const artist = mentionedArtist(p);
  params.prompt = artist
    ? `Original ${params.genre || "afrobeats"} beat with a contemporary bounce and feel, not copying any artist. ${original.slice(0, 200)}`.slice(0, 500)
    : original.trim().slice(0, 500);
  return params;
}

function scaleDirection(d: ProductionDirection, factor: number): ProductionDirection {
  if (factor === 1) return d;
  const walk = (v: unknown): unknown => {
    if (typeof v === "number") return Math.max(-1, Math.min(1, v * factor));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[k] = k === "confidence" ? val : walk(val);
      }
      return out;
    }
    return v;
  };
  return walk(d) as ProductionDirection;
}

/** Direction parser + feel vocabulary it does not cover yet. */
function feelDirection(p: string, original: string): { direction: ProductionDirection; matched: string[]; summary: string } {
  const parsed = parseProductionDirection(p);
  const d: ProductionDirection = JSON.parse(JSON.stringify(parsed.direction));
  const matched = [...parsed.matched];
  const bits: string[] = [];

  const add = (name: string, bit: string, apply: () => void) => {
    matched.push(name);
    bits.push(bit);
    apply();
  };

  if (/\bslap|hit(s)? harder|punch(y|ier)?|knock\b/.test(p))
    add("slap", "make it hit harder", () => {
      d.dynamics = { ...(d.dynamics || {}), punch: 0.55 };
      d.character = { ...(d.character || {}), energetic: 0.45 };
      d.arrangement = { ...(d.arrangement || {}), chorusEnergy: 0.4 };
    });
  if (/\bemotional|more feeling|feel it more|heartfelt|touching\b/.test(p))
    add("emotional", "lean into the emotion", () => {
      d.character = { ...(d.character || {}), intimate: 0.45, raw: 0.3 };
      d.vocal = { ...(d.vocal || {}), intimacy: 0.45 };
      d.space = { ...(d.space || {}), ambience: 0.3 };
    });
  if (/\btoo empty|empty|thin|hollow|not full\b/.test(p))
    add("empty", "fill it out with layers", () => {
      d.layers = { ...(d.layers || {}), harmonies: 0.45, backgrounds: 0.45, adlibs: 0.3 };
      d.space = { ...(d.space || {}), width: 0.35 };
    });
  if (/\btoo busy|busy|cluttered|crowded\b/.test(p))
    add("busy", "give it breathing room", () => {
      d.layers = { ...(d.layers || {}), backgrounds: -0.35, adlibs: -0.3 };
      d.beatIntegration = { ...(d.beatIntegration || {}), masking: 0.4, ducking: 0.3 };
    });
  if (/\bmuddy|mud\b/.test(p))
    add("muddy", "clean up the mud", () => {
      d.vocal = { ...(d.vocal || {}), brightness: 0.4, warmth: -0.3 };
      d.beatIntegration = { ...(d.beatIntegration || {}), masking: 0.45 };
      d.character = { ...(d.character || {}), polished: 0.35 };
    });
  if (/\bswallowing|drowning|covering my voice|beat is too loud over\b/.test(p))
    add("buried", "bring your voice over the beat", () => {
      d.vocal = { ...(d.vocal || {}), leadPresence: 0.55 };
      d.beatIntegration = { ...(d.beatIntegration || {}), vocalForwardness: 0.5, ducking: 0.35 };
    });
  if (/\bsidechain|duck(ing)?\b/.test(p))
    add("ducking", "let the beat duck around your voice", () => {
      d.beatIntegration = { ...(d.beatIntegration || {}), ducking: 0.55, masking: 0.3 };
    });
  if (/\bbrighter|more shine|dull\b/.test(p) && !matched.includes("muddy"))
    add("bright", "add some shine", () => {
      d.vocal = { ...(d.vocal || {}), brightness: 0.45 };
    });
  if (/\bwarmer|warmth|cold sounding\b/.test(p))
    add("warm", "warm it up", () => {
      d.vocal = { ...(d.vocal || {}), warmth: 0.45 };
      d.character = { ...(d.character || {}), intimate: 0.3 };
    });
  if (/\bchorus\b/.test(p) && /\bbigger|lift|stronger|harder|open\b/.test(p) && !matched.includes("chorus_lift"))
    add("chorus_bigger", "make the chorus bigger", () => {
      d.arrangement = { ...(d.arrangement || {}), chorusEnergy: 0.55 };
      d.sections = { ...(d.sections || {}), chorus: { energy: 0.55, width: 0.4, space: 0.3 } };
      d.layers = { ...(d.layers || {}), harmonies: 0.35 };
    });
  if (/\bmore (harmonies|harmony)\b/.test(p))
    add("more_harmonies", "bring more harmonies in", () => {
      d.layers = { ...(d.layers || {}), harmonies: 0.5 };
    });
  if (/\bmore ad-libs\b/.test(p))
    add("more_adlibs", "let the ad-libs play more", () => {
      d.layers = { ...(d.layers || {}), adlibs: 0.5 };
    });
  if (/\bmore doubles?\b/.test(p))
    add("more_doubles", "stack the doubles more", () => {
      d.layers = { ...(d.layers || {}), doubles: 0.5 };
    });

  const factor = /\ba little|slight|subtle|not too much\b/.test(p)
    ? 0.5
    : /\ba lot|much more|way more|very\b/.test(p)
      ? 1.3
      : 1;
  const direction = scaleDirection(d, factor);
  direction.sourcePrompt = original.trim().slice(0, 500);
  const summary = bits.length
    ? `Got it — I'll ${bits.join(" and ")}${factor === 0.5 ? ", just a little" : ""}.`
    : parsed.plainSummary;
  direction.plainSummary = summary;
  return { direction, matched, summary };
}

function dedupeDaw(actions: DawAction[]): DawAction[] {
  const out: DawAction[] = [];
  const seen = new Set<string>();
  for (const a of actions) {
    const key = JSON.stringify(a);
    if (seen.has(key)) continue;
    // A whole-track fx_set duplicating an fx delta on the same param is
    // the console parser double-counting one request — keep the delta.
    if (a.type === "fx_set") {
      const keys = Object.keys(a.patch);
      const dup = keys.length === 1 && actions.some(
        (b) => b.type === "fx" && b.trackId === a.trackId && b.key === keys[0]
      );
      if (dup) continue;
    }
    seen.add(key);
    out.push(a);
  }
  return out.slice(0, 8);
}

function dawActionsFor(p: string, ctx: ApChatContext): DawAction[] {
  const plan = parseConsoleCommands({
    prompt: p,
    tracks: ctx.tracks,
    sections: ctx.sections,
    selectedTrackId: ctx.selectedTrackId,
  });
  return dedupeDaw(plan.actions);
}

function trackNamed(p: string, ctx: ApChatContext): boolean {
  if (/\b(lead|harmony|harmonies|ad-libs|double|beat|vocal|voice|this track|selected)\b/.test(p)) return true;
  return ctx.tracks.some((t) => p.includes(t.label.toLowerCase()));
}

function vocalTrack(ctx: ApChatContext) {
  return (
    ctx.tracks.find((t) => t.id === ctx.selectedTrackId && t.kind === "vocal") ||
    ctx.tracks.find((t) => t.kind === "vocal" && /lead|main/i.test(t.label)) ||
    ctx.tracks.find((t) => t.kind === "vocal")
  );
}

const CLARIFY_FEEL: ApChatClarifyOption[] = [
  { id: "vocal", label: "My vocal", send: "Bring my vocal forward and make it warmer" },
  { id: "chorus", label: "The chorus", send: "Make the chorus bigger" },
  { id: "beat", label: "The beat", send: "Make the beat bounce more" },
  { id: "space", label: "Too empty", send: "It is too empty, fill it out" },
];

function routeSegment(
  message: string,
  ctx: ApChatContext,
  lastTarget: string | null,
  inMulti: boolean
): RouteResult {
  const original = message.trim();
  const p = normalizeForRouting(original);
  const plan = (init: PlanInit) =>
    ({ plan: makePlan(ctx, { ...init, appendCost: inMulti ? false : init.appendCost }) }) as RouteResult;

  if (!p) {
    return plan({
      outcome: "clarify",
      category: "general",
      reply: "Tell me what you want for the song — a beat, a vocal fix, a mix move, anything.",
      clarifyOptions: CLARIFY_FEEL,
    });
  }

  // Greetings / thanks / bare yes-no
  if (/^(hi|hello|hey|yo|good (morning|afternoon|evening)|how far)[!. ]*$/.test(p)) {
    return plan({
      outcome: "coach",
      category: "general",
      reply:
        ctx.stage === "no_beat"
          ? "How far! No beat yet — tell me the vibe and I'll build one, or we can write the hook first."
          : ctx.stage === "produced"
            ? "How far! Your song is produced. Want a mix tweak, an export, or help with what's next?"
            : "How far! Tell me what the song needs — beat, vocal, mix, anything.",
    });
  }
  if (/^(thanks|thank you|nice|great|perfect|ok|okay)[!. ]*$/.test(p)) {
    return plan({
      outcome: "coach",
      category: "general",
      reply: "Anytime. What's the next move for the song?",
    });
  }

  // Take purpose identification — AP uses purpose for produce/mix
  // decisions, but chat cannot relabel a take; the Takes panel chips do.
  if (
    /\b(which|what) takes?\b/.test(p) &&
    /\b(unidentified|not identified|never identify|no purpose|without (a )?purpose|unknown)\b/.test(p)
  ) {
    const unidentified = ctx.tracks.filter(
      (t) => t.kind === "vocal" && (!t.role || t.role === "unknown")
    );
    const noAudio = ctx.tracks.filter((t) => t.kind === "vocal" && t.hasAudio === false);
    const list = unidentified.length
      ? unidentified.map((t) => `"${t.label}"`).join(", ")
      : null;
    return plan({
      outcome: "coach",
      category: "vocal_production",
      reply: list
        ? `These takes have no purpose set yet: ${list}. Open the Takes panel and tap the purpose chip on each one (lead, harmony, ad-lib, double) — that's how I know how to treat them when I produce and mix. I can't relabel them from chat, so I won't pretend I did.${noAudio.length ? ` Also, ${noAudio.map((t) => `"${t.label}"`).join(", ")} has no audio yet.` : ""}`
        : "Every vocal take I can see already has a purpose set, so I'm good to produce and mix with them. If one is wrong, change its chip in the Takes panel and tell me.",
      suggestions: ["Guide me on harmonies", "Produce it", "What's missing?"],
      lastTarget: "takes",
    });
  }
  const purposeMatch = p.match(
    /\b(?:this|that) (?:take|one|vocal|track)\b.*?\b(?:na|is|be)\b\s*(?:the\s+|a\s+)?(lead|harmony|harmonies|ad-libs?|double|background|choir)\b/
  ) || p.match(/\b(?:this|that) (?:take|one) na (lead|harmony|ad-libs?|double|background|choir)\b/);
  if (purposeMatch) {
    const purpose = purposeMatch[1].replace("harmonies", "harmony");
    return plan({
      outcome: "coach",
      category: "vocal_production",
      reply: `Noted — that take is the ${purpose}. To make it official, set its purpose chip to "${purpose}" in the Takes panel; that's what I read when I produce and mix, so I treat it as ${purpose} and not as a lead. I can't relabel it from chat, so I haven't changed anything yet — tap the chip and we're set.`,
      suggestions: ["Which takes are unidentified?", "Guide me on harmonies", "Produce it"],
      lastTarget: purpose,
    });
  }

  // Can't cases — honest, always with the closest alternative.
  const artist = mentionedArtist(p);
  if (
    /\b(clone|replace|swap)\b.*\b(voice|vocal)\b/.test(p) ||
    /\bsing\b[^.?!]*\bfor me\b/.test(p) ||
    (artist !== null && /\bclone\b/.test(p)) ||
    (artist && /\b(exactly like|sound like|voice of)\b/.test(p) && /\bvoice|sing\b/.test(p))
  ) {
    return plan({
      outcome: "cant",
      category: "vocal_production",
      reply:
        "I can't clone another singer's voice or replace yours with theirs — and honestly, your own voice is the point of this song. What I can do: produce your take properly (tune, timing, doubles, harmonies, space) so it carries like a record. Want me to guide a stronger take first, or produce what you have?",
      suggestions: ["Guide my recording", "Produce it", "Make my vocal sound pro"],
      lastTarget: "vocal",
    });
  }
  if (/\blive band|real band|hire (a )?band|session musicians\b/.test(p)) {
    return plan({
      outcome: "cant",
      category: "arrangement",
      reply:
        "I can't record a live band for you from here. Closest thing: a new beat version with live-feel instrumentation (real-feeling drums, guitar, keys) under your vocal. Want me to build that?",
      suggestions: ["Make a live-feel beat", "Guide my recording", "What's missing?"],
      lastTarget: "beat",
    });
  }
  if (/\b(completely|totally|very) off[- ]?key\b|\bfix every note\b|\bwrong notes? (everywhere|all over)\b/.test(p)) {
    return plan({
      outcome: "cant",
      category: "vocal_production",
      reply:
        "If the take is that far off key, tuning it note-by-note will sound robotic — no producer would print that. The real fix is a fresh take, and I'll guide you line by line so it lands. If it's only a few notes drifting, say \"tune my vocal\" and I'll polish what's there.",
      suggestions: ["Guide my recording", "Tune my vocal", "What should I record first?"],
      lastTarget: "vocal",
    });
  }

  // Undo
  if (/\bundo\b|\btake that back\b|\brevert\b/.test(p)) {
    return plan({
      outcome: "execute",
      category: "session",
      reply: "Undoing the last tweak — back to the previous version.",
      actions: [{ kind: "tweak_undo", label: "Undo last tweak" }],
      lastTarget: lastTarget,
    });
  }

  // Share / stems
  if (/\bshare\b|\bpublic link\b|\bsend (it|the song) to\b|\bpost it\b/.test(p)) {
    return plan({
      outcome: "cant",
      category: "session",
      reply:
        "I can't create a public share link from chat yet. Closest thing: export the WAV/MP3 and send that file anywhere. If your song is in the showcase, share it from there so people hear the produced version.",
      suggestions: ctx.downloadUnlocked ? ["Export WAV", "Export MP3"] : ["Unlock download", "Export WAV"],
      lastTarget: "export",
    });
  }
  if (/\bstems?\b|\bseparate tracks\b|\binstrumental only\b|\bvocals? only (export|download|file)\b/.test(p)) {
    return plan({
      outcome: "cant",
      category: "session",
      reply:
        "I can't split stems from chat yet — that's not a button I have. The full produced mix is what I can hand you right now; export the WAV and it's the best quality version of the song.",
      suggestions: ctx.downloadUnlocked ? ["Export WAV"] : ["Unlock download", "Export WAV"],
      lastTarget: "export",
    });
  }

  // Export / download / unlock
  const wantsUnlock = /\bunlock\b/.test(p);
  const wantsDownload = /\b(download|export|get|send me)\b/.test(p) && /\b(wav|mp3|file|song|audio|download|export)\b/.test(p) || /\bexport\b/.test(p);
  if (wantsUnlock || wantsDownload) {
    const format = /\bmp3\b/.test(p) ? "mp3" : "wav";
    if (ctx.downloadUnlocked && !wantsUnlock) {
      if (!ctx.hasMaster) {
        return plan({
          outcome: "coach",
          category: "session",
          reply: "Download is unlocked, but there's no produced song to export yet. Record your vocal and produce it first, then I'll hand you the file.",
          suggestions: ["Guide my recording", "Produce it"],
          lastTarget: "export",
        });
      }
      return plan({
        outcome: "execute",
        category: "session",
        reply: `Here's your ${format.toUpperCase()} — downloading the produced song.`,
        actions: [{ kind: "download", format, label: `Download ${format.toUpperCase()}` }],
        lastTarget: "export",
      });
    }
    if (ctx.downloadUnlocked && wantsUnlock) {
      return plan({
        outcome: "execute",
        category: "session",
        reply: "Already unlocked — no need to pay again. Here's the WAV.",
        actions: ctx.hasMaster
          ? [{ kind: "download", format: "wav", label: "Download WAV" }]
          : [],
        lastTarget: "export",
      });
    }
    // Locked: one confirmation unlocks, then downloads if a master exists.
    const actions: ApChatAction[] = [
      { kind: "unlock_download", label: "Unlock download" },
    ];
    if (ctx.hasMaster) actions.push({ kind: "download", format, label: `Download ${format.toUpperCase()}` });
    return plan({
      outcome: "plan",
      category: "session",
      reply: ctx.hasMaster
        ? `Your song is produced. Unlocking gives you the WAV and MP3 exports — confirm and I'll unlock and download the ${format.toUpperCase()}.`
        : "Unlocking covers your WAV and MP3 exports once the song is produced. Confirm and it's yours for this song.",
      actions,
      lastTarget: "export",
    });
  }

  // Rename project vs track
  if (/\brename\b|\bcall (this|the) (song|project)\b|\bname (this|the) (song|project)\b/.test(p)) {
    if (/\btrack|layer\b/.test(p) || (/\blead|harmony|ad-libs|double\b/.test(p) && !/\bsong|project\b/.test(p))) {
      const actions = dawActionsFor(original.toLowerCase(), ctx);
      if (actions.length) {
        return plan({
          outcome: "execute",
          category: "session",
          reply: `Done in the Console: ${actions.map((a) => a.label).join(", ")}.`,
          actions: actions.map((a) => ({ kind: "daw" as const, action: a, label: a.label })),
          lastTarget: "track",
        });
      }
    }
    const titleMatch = original.match(/\b(?:to|as|:)\s*["“]?([^"”\n]{1,80})["”]?\s*$/i);
    const title = titleMatch?.[1]?.trim().replace(/[.!]+$/, "");
    if (title && !/^(it|this|that)$/i.test(title)) {
      return plan({
        outcome: "execute",
        category: "session",
        reply: `Renaming the project to "${title.slice(0, 80)}".`,
        actions: [{ kind: "rename_project", title: title.slice(0, 80), label: `Rename to ${title.slice(0, 80)}` }],
        lastTarget: "project",
      });
    }
    return plan({
      outcome: "clarify",
      category: "session",
      reply: "What should I call it? Say it like: rename the project to Lagos Nights.",
      clarifyOptions: [
        { id: "keep", label: `Keep "${ctx.title}"`, send: "Keep the current name" },
      ],
      lastTarget: "project",
    });
  }

  // Beat create / change (before produce: "produce a beat" is a beat)
  const beatNoun = /\bbeat|instrumental\b/.test(p);
  const beatCreate =
    (beatNoun && /\b(create|make|generate|new|build|give me|need|want|another|different|switch|change|remake|redo|rework)\b/.test(p)) ||
    /\b(change|switch) (the )?(genre|key|tempo)\b/.test(p) ||
    (/\b(switch|change) (it |this )?to\b/.test(p) && GENRES.some(([re]) => re.test(p))) ||
    /\b(faster|slower) beat\b|\bbeat (faster|slower)\b|\bmake the beat (faster|slower)\b/.test(p) ||
    /\bmore bounce\b|\bbounce in the drums\b/.test(p) ||
    /\b(more|heavier|lighter|less) (drums|bass)\b|\bbass is too much\b/.test(p) ||
    (ctx.stage === "no_beat" && /\b(groove|party|scatter)\b/.test(p)) ||
    (ctx.stage === "no_beat" && GENRES.some(([re]) => re.test(p)) && /\b(make|create|give|want|need)\b/.test(p));
  if (beatCreate && !/\bbeat (is )?(too loud|too quiet|louder|quieter)\b/.test(p)) {
    const params = extractBeatParams(p, original, ctx);
    if (!params.genre && ctx.genre && ctx.hasBeat) params.genre = ctx.genre;
    const label = params.editSection
      ? `Rework the ${params.editSection.replace("_", "-")} of the beat`
      : `Generate ${params.genre ? `${params.genre} ` : ""}beat`;
    const tempoKeyNote =
      /\btempo|bpm|faster|slower|key\b/.test(p) && ctx.hasBeat
        ? " Tempo and key live inside the beat itself, so this makes a new beat version — your vocal stays right where it is."
        : "";
    return plan({
      outcome: "plan",
      category: "beat",
      reply: ctx.hasBeat
        ? `I'll make a new beat version${params.genre ? ` — ${params.genre}` : ""}${params.tempo ? ` at ${params.tempo} BPM` : ""}${params.key ? ` in ${params.key}` : ""}.${tempoKeyNote} Confirm and I'll generate it.`
        : `I'll build you a ${params.genre || "fresh"} beat${params.tempo ? ` at ${params.tempo} BPM` : ""}${params.mood ? `, ${params.mood} mood` : ""}. Confirm and I'll generate it.`,
      actions: [{ kind: "generate_beat", params, label }],
      lastTarget: "beat",
    });
  }

  // Produce / re-produce
  if (
    /\bproduce\b|\bmix ?master\b|\bmix and master\b|\bfinalize\b|\brender the song\b|\bfinal version\b/.test(p) &&
    !beatNoun
  ) {
    if (!ctx.hasVocal) {
      return plan({
        outcome: "coach",
        category: "session",
        reply:
          "There's no vocal to produce around yet — your voice is the song. Record your lead first (I'll guide you), then produce and I'll mix and master everything around it.",
        suggestions: ["Guide my recording", "What should I record first?", "Write me a hook"],
        lastTarget: "vocal",
      });
    }
    return plan({
      outcome: "plan",
      category: "session",
      reply: ctx.hasMaster
        ? "I'll re-produce it as a new version with your current direction — the old version stays until you say otherwise. Confirm to run it."
        : "I'll produce it: mix your vocal into the beat, add the layers and space, and master it ready to share. Confirm to run it.",
      actions: [{ kind: "produce", label: ctx.hasMaster ? "Re-produce the song" : "Produce the song" }],
      lastTarget: "produce",
    });
  }

  // Vocal guidance
  if (
    /\bguide\b|\bhow (do|should) i (sing|record)\b|\bwhat should i record\b|\brecord first\b|\brecording (order|tips|guide)\b/.test(p)
  ) {
    const part = /\bharmon/.test(p)
      ? "harmony"
      : /\bad-libs/.test(p)
        ? "ad-lib"
        : /\bdouble/.test(p)
          ? "double"
          : /\bchoir\b/.test(p)
            ? "choir"
            : /\bchorus|hook\b/.test(p)
              ? "chorus"
              : /\bverse\b/.test(p)
                ? "verse"
                : "lead";
    const orderNote = /\brecord first|what should i record\b/.test(p)
      ? " Order that works: lead first (the full song), then doubles on the chorus, harmonies, and ad-libs last when you're feeling it. "
      : " ";
    return plan({
      outcome: "execute",
      category: "vocal_production",
      reply: `Here's your ${part} guidance — sing it like the guide says, close to the mic, one section at a time.${orderNote}Record a take and tell me how it felt.`,
      actions: [{ kind: "vocal_guidance", part, label: `${part[0].toUpperCase()}${part.slice(1)} guidance` }],
      lastTarget: part,
    });
  }

  // Songwriting — creative text goes to the model; length is coaching.
  if (/\b(shorter|longer|length|2 minutes|two minutes|trim the song|cut the song)\b/.test(p) && /\bsong|it\b/.test(p)) {
    return plan({
      outcome: "coach",
      category: "songwriting",
      reply:
        "I can't trim a rendered song from chat, but structure is in your hands: a tight song is usually intro (short), verse, chorus, verse, chorus, bridge or final chorus, outro. If yours drags, the usual cut is a long intro or a third verse. Tell me which section feels long and I'll help you reshape it before the next produce.",
      suggestions: ["What's missing?", "Write an outro", "Make the chorus bigger"],
      lastTarget: "structure",
    });
  }
  if (
    /\b(write|give me|help me (write|finish)|come up with|need|want)\b[^.?!]*\b(lyrics|hook|verse|chorus|outro|bridge|title|rhymes?|melody|ad-libs? ideas|lines?)\b/.test(p) ||
    /\bfinish this line\b/.test(p) ||
    /\bwhat should the title be\b/.test(p)
  ) {
    return needsModel("songwriting", `Creative writing request: "${original.slice(0, 200)}". Write in the artist's voice, offer to save it.`);
  }

  // Sound-judgement questions: when AP has heard the audio (or a master
  // + inventory exists), answer from that evidence via the model —
  // never a generic checklist. Rules below are the no-data fallback.
  if (
    (ctx.listening?.summary || ctx.hasMaster) &&
    (/\bwhat'?s missing\b|\bwhat is missing\b|\bwhat else (does|do) (it|i) need\b/.test(p) ||
      /\bis my chorus (strong|good|weak)\b|\bchorus strong\b/.test(p) ||
      /\bhow (does|do|is)\b[^.?!]*\b(sound|sounding|feel|feeling)\b/.test(p))
  ) {
    return needsModel(
      "coaching",
      "Answer from listening notes, track inventory and measured analysis in context. Name what is actually there, the weakest thing, and the one fix. No generic checklist, never claim you cannot hear it, never deny the produced master."
    );
  }
  // Coaching questions with rule answers
  if (/\bwhat'?s missing\b|\bwhat is missing\b|\bwhat else (does|do) (it|i) need\b/.test(p)) {
    const reply =
      ctx.stage === "no_beat"
        ? "Right now: a beat and a hook. Everything else builds on those two. Pick a vibe and I'll make the beat, or we write the hook first."
        : ctx.stage === "beat_no_vocal"
          ? "Your voice. The beat is waiting — record the lead first, then doubles and harmonies on the chorus. That's the whole missing piece."
          : ctx.stage === "vocal_recorded"
            ? "You've got beat and vocal. What's missing is the produce pass — mix, layers, space, master — and maybe harmonies/ad-libs on the chorus if you haven't recorded them."
            : ctx.stage === "produced"
              ? "The song is produced, so what's left is taste: is the chorus lifting enough, are there ad-libs answering the lead, does the outro land? Tell me which part feels flat and I'll work on it. And if you haven't exported yet, that's the last step."
              : "Hard to say without seeing the full session — tell me what you have so far (beat? vocal? produced?) and I'll point at the gap.";
    return plan({ outcome: "coach", category: "coaching", reply, lastTarget: "song" });
  }
  if (/\bis my chorus (strong|good|weak)\b|\bchorus strong\b/.test(p)) {
    return plan({
      outcome: "coach",
      category: "coaching",
      reply:
        "Honest check you can run yourself: hum the chorus once, walk away, and see if it comes back to you in five minutes — if yes, it's strong. In the mix it should also lift above the verse: more layers, wider, more energy. I can push that lift on the next produce, and guide extra harmony/ad-lib takes if the chorus feels thin.",
      suggestions: ["Make the chorus bigger", "Guide me on harmonies", "Write me a hook"],
      lastTarget: "chorus",
    });
  }
  if (/\bwhy\b.*\b(buried|quiet|hidden|behind|swallowed)\b|\bvocal.*\bburied\b/.test(p)) {
    return plan({
      outcome: "coach",
      category: "coaching",
      reply:
        "Usually it's the beat fighting your voice in the same frequencies, plus the vocal sitting too low. The fix is presence up, a little space carved out of the beat, and gentle ducking so the beat breathes around you. Want me to apply that on the next produce?",
      suggestions: ["Bring my vocal forward", "Produce it", "Make my vocal louder"],
      lastTarget: "vocal",
    });
  }
  if (/\bwhat (do|should) i do next\b|\bnext step\b/.test(p)) {
    const reply =
      ctx.stage === "no_beat"
        ? "Make the beat first — tell me a genre and mood. Or write the hook while the idea is fresh."
        : ctx.stage === "beat_no_vocal"
          ? "Record your lead vocal. I'll guide you section by section."
          : ctx.stage === "vocal_recorded"
            ? "Produce it. That's where your vocal becomes a record — then we tweak taste from there."
            : ctx.stage === "produced"
              ? "Listen once on your phone speaker, fix anything that jumps out, then export and share it."
              : "Tell me where the song is — beat, vocal, or produced — and I'll give you the exact next step.";
    return plan({ outcome: "coach", category: "coaching", reply, lastTarget: "song" });
  }
  if (/\bhow many (harmony|harmonies|double|layers)\b/.test(p)) {
    return plan({
      outcome: "coach",
      category: "coaching",
      reply:
        "For a chorus that feels full without getting messy: lead, one double, and two harmony lines (one above, one below) is the sweet spot. Verses usually stay lean — lead plus maybe a soft double on the last lines. Record them as separate takes and set each take's purpose in the Takes panel so I mix them right.",
      suggestions: ["Guide me on harmonies", "Which takes are unidentified?"],
      lastTarget: "harmony",
    });
  }
  if (/\bready to release\b|\brelease ready\b/.test(p)) {
    return plan({
      outcome: "coach",
      category: "coaching",
      reply: ctx.hasMaster
        ? "Checklist: produced master ✓. Now listen on phone speaker and in a car or earbuds — if the vocal stays clear and the chorus lifts on both, you're ready. Export the WAV for distribution, MP3 for sharing."
        : "Not yet — there's no produced master. Record/finish the vocal, produce it, do a phone-speaker check, then export. I'll walk you through each step.",
      suggestions: ctx.hasMaster ? ["Export WAV", "Check how it sounds on phone speaker"] : ["Produce it", "Guide my recording"],
      lastTarget: "song",
    });
  }
  if (/\b(loud enough|streaming|spotify|apple music)\b/.test(p) && /\b(is|how|loud)\b/.test(p) && !/\bmake\b/.test(p)) {
    return plan({
      outcome: "coach",
      category: "mastering",
      reply:
        "Streaming services turn loud songs down to a common level, so chasing maximum loudness backfires — what matters is a clean, punchy master that doesn't squash your vocal. Our produce master already targets that zone. If yours feels quiet next to other songs, I can push the master a touch without crushing it.",
      suggestions: ["Make the master louder for streaming", "Export WAV"],
      lastTarget: "master",
    });
  }

  // Mastering moves
  if (
    /\bmaster\b.*\b(louder|quiet|streaming)\b|\blouder for streaming\b|\bphone speaker\b|\bfinal is too quiet\b|\boverall (louder|quieter)\b/.test(p)
  ) {
    const phone = /\bphone\b/.test(p);
    const direction: ProductionDirection = {
      dynamics: { punch: 0.35 },
      character: { polished: 0.4 },
      vocal: { leadPresence: phone ? 0.35 : 0.15 },
      sourcePrompt: original.slice(0, 500),
      plainSummary: phone ? "Master checked for phone speakers" : "Louder, streaming-ready master",
    };
    const actions: ApChatAction[] = [];
    if (ctx.hasMaster) {
      actions.push({
        kind: "tweak",
        prompt: phone
          ? "Master check for phone speakers: keep the vocal clear and present on small speakers, mono-safe low end, clean loudness without squashing"
          : "Make the master a touch louder and streaming-ready: clean loudness, keep punch and vocal clarity, no squashing",
        scope: "song",
        taskId: null,
        label: phone ? "Phone-speaker master check" : "Streaming-ready master",
      });
    }
    actions.push({ kind: "direction", direction, label: "Mastering direction" });
    return plan({
      outcome: "execute",
      category: "mastering",
      reply: phone
        ? "I'll set the master so your vocal stays clear on a phone speaker — that's where most people will hear it — and keep that for future produces too. Play it on your phone after and tell me if the voice still cuts through."
        : ctx.hasMaster
          ? "I'll push the rendered master a touch louder, streaming-style — clean and punchy, not squashed — and keep that direction for re-produces. Streaming turns everything to one level anyway, so clarity wins."
          : "I'll bake a streaming-ready master direction into the next produce — clean loudness, no squashing. Produce it and that's the master you get.",
      actions,
      lastTarget: "master",
    });
  }

  // Vocal cleanup tweaks: autotune / timing / de-ess / breaths / noise
  if (
    /\bautotune\b|\btune my vocal\b|\bpitch\b|\btiming\b|\balign\b|\bde-?ess\b|\bs sounds\b|\bbreaths?\b|\bnoise\b|\bclean up (the|my) (vocal|take)\b/.test(p)
  ) {
    const lead = vocalTrack(ctx);
    const trackScoped = trackNamed(p, ctx) && lead;
    const what = /\bautotune|tune|pitch\b/.test(p)
      ? /\btoo much|less|natural|reduce\b/.test(p)
        ? "Ease the autotune back so the vocal sounds natural, keep gentle pitch polish"
        : "Polish the vocal pitch with natural-sounding tuning, keep the character"
      : /\btiming|align|dragging|late|early\b/.test(p)
        ? "Tighten the vocal timing so phrases sit on the beat, keep it human"
        : /\bde-?ess|s sounds|harsh\b/.test(p)
          ? "De-ess the vocal: tame harsh s sounds without dulling the voice"
          : /\bbreaths?\b/.test(p)
            ? "Clean up breaths between lines, keep the performance natural"
            : "Clean up the vocal take: reduce noise, keep the voice natural";
    return plan({
      outcome: "execute",
      category: "vocal_production",
      reply: `On it — ${what.charAt(0).toLowerCase()}${what.slice(1)}. This renders as a new version, so you can undo if you don't love it.`,
      actions: [
        {
          kind: "tweak",
          prompt: what,
          scope: trackScoped ? "track" : "song",
          taskId: trackScoped ? lead.id : null,
          label: what.split(":")[0].slice(0, 60),
        },
      ],
      lastTarget: "vocal",
    });
  }

  // Arrangement: drops / mutes / builds / risers / silence / throws
  const sectionRef = ctx.sections.find((s) =>
    new RegExp(`\\b${s.label.toLowerCase().replace(/[^a-z0-9 ]/g, "")}\\b`).test(p)
  ) || ctx.sections.find((s) => /chorus|hook/i.test(s.label) && /\bchorus|hook\b/.test(p));
  if (/\b(mute|drop|cut|silence|remove)\b/.test(p) && /\bbefore\b/.test(p) && (beatNoun || /\beverything|all\b/.test(p)) && sectionRef) {
    const targets = /\beverything|all\b/.test(p)
      ? ctx.tracks
      : ctx.tracks.filter((t) => t.kind === "beat");
    const actions: ApChatAction[] = [];
    for (const t of targets.slice(0, 4)) {
      actions.push(
        {
          kind: "daw",
          action: {
            type: "automation_ramp", trackId: t.id, param: "gainDb",
            startMs: Math.max(0, sectionRef.startMs - 1500), endMs: sectionRef.startMs,
            startValue: 0, endValue: -24,
            label: `Drop ${t.label} before ${sectionRef.label}`,
          },
          label: `Drop ${t.label} before ${sectionRef.label}`,
        },
        {
          kind: "daw",
          action: {
            type: "automation_ramp", trackId: t.id, param: "gainDb",
            startMs: sectionRef.startMs, endMs: sectionRef.startMs + 300,
            startValue: -24, endValue: 0,
            label: `Bring ${t.label} back at ${sectionRef.label}`,
          },
          label: `Bring ${t.label} back at ${sectionRef.label}`,
        }
      );
    }
    if (actions.length) {
      return plan({
        outcome: "execute",
        category: "arrangement",
        reply: `Dropping ${/\beverything|all\b/.test(p) ? "everything" : "the beat"} right before the ${sectionRef.label.toLowerCase()} so it hits harder when it lands — set in the Console timeline.`,
        actions,
        lastTarget: "arrangement",
      });
    }
  }
  if (/\bbuild into\b|\briser\b|\bsilence before\b|\bfx throw\b|\btransition\b|\bbuild up\b/.test(p)) {
    const { direction, summary } = feelDirection(p, original);
    const dir: ProductionDirection = {
      ...direction,
      arrangement: { ...(direction.arrangement || {}), chorusEnergy: 0.45 },
      sections: { ...(direction.sections || {}), pre_chorus: { energy: 0.4, space: 0.25 }, chorus: { energy: 0.5, width: 0.35 } },
    };
    return plan({
      outcome: "execute",
      category: "arrangement",
      reply: /\briser\b/.test(p)
        ? "I can't drop a riser sample in from chat, but I'll build the energy into the chorus on the next produce so the lift still lands. " + summary.replace(/^Got it — /, "")
        : `${summary} That shapes the next produce — the build, the breath before the chorus, then the lift.`,
      actions: [{ kind: "direction", direction: dir, label: "Arrangement build" }],
      lastTarget: "arrangement",
    });
  }

  // Reference vibe — direction, never copying the artist
  if (artist && /\bvibe|style|like|feel|energy\b/.test(p)) {
    const direction: ProductionDirection = {
      references: { genre: ctx.genre || "Afrobeats", mood: "contemporary bounce" },
      character: { energetic: 0.45, polished: 0.35 },
      dynamics: { punch: 0.4 },
      arrangement: { chorusEnergy: 0.45 },
      sourcePrompt: original.slice(0, 500),
      plainSummary: "Contemporary bounce and energy, in your own voice",
    };
    return plan({
      outcome: "execute",
      category: "mix",
      reply:
        "I hear the reference — I'll take the bounce, energy and polish of that world and put it around your voice. We won't copy the artist; the goal is your record with that kind of confidence. It lands on the next produce.",
      actions: [{ kind: "direction", direction, label: "Reference vibe direction" }],
      lastTarget: "vibe",
    });
  }

  // Vague feel that needs one question
  if (/\bit is not sweet\b|\bnot sweet\b|\bno sweet\b|\bsomething is off\b|\bit is not right\b/.test(p)) {
    return plan({
      outcome: "clarify",
      category: "mix",
      reply: "I hear you — e never sweet yet. Which part is holding it back?",
      clarifyOptions: CLARIFY_FEEL,
      lastTarget: lastTarget,
    });
  }
  if (/\bmake it better\b|\bimprove it\b|\bfix it\b/.test(p)) {
    if (ctx.stage === "unknown" || ctx.stage === "no_beat") {
      return plan({
        outcome: "clarify",
        category: "general",
        reply: "Better how? Pick the one that's bothering you most and I'll go straight at it.",
        clarifyOptions: CLARIFY_FEEL,
        lastTarget: lastTarget,
      });
    }
    const { direction } = feelDirection("make it better", original);
    const actions: ApChatAction[] = [
      { kind: "direction", direction, label: "Light polish direction" },
    ];
    if (ctx.hasMaster) {
      actions.unshift({
        kind: "tweak",
        prompt: "Light overall polish: vocal presence, clean low end, gentle width, keep the character",
        scope: "song",
        taskId: null,
        label: "Polish the master",
      });
    }
    return plan({
      outcome: "execute",
      category: "mix",
      reply:
        "I'll give it a careful polish — vocal presence, cleaner low end, a touch of width — nothing drastic. If one part still bothers you after, tell me which and we'll go deeper there.",
      actions,
      lastTarget: "song",
    });
  }

  // Follow-ups resolved against lastTarget
  const followUp = /\b(bigger|louder|more|again|too much|a little|small|less|softer)\b/.test(p) &&
    p.split(/\s+/).length <= 6 &&
    !/\b(reverb|delay|vocal|chorus|beat|harmony|ad-libs|master|emotional|empty|slap)\b/.test(p);
  if (followUp && lastTarget) {
    const less = /\btoo much|less|softer\b/.test(p);
    const target = lastTarget.toLowerCase();
    const dirFor = (d: ProductionDirection, label: string, reply: string) =>
      plan({
        outcome: "execute",
        category: "mix",
        reply,
        actions: [{ kind: "direction", direction: { ...d, sourcePrompt: original.slice(0, 500) }, label }],
        lastTarget,
      });
    const sign = less ? -1 : 1;
    if (/chorus/.test(target))
      return dirFor(
        { arrangement: { chorusEnergy: 0.4 * sign }, sections: { chorus: { energy: 0.4 * sign, width: 0.3 * sign } } },
        less ? "Ease the chorus back" : "Chorus bigger again",
        less ? "Easing the chorus back a touch on the next produce." : "Chorus bigger again — more lift, more width on the next produce."
      );
    if (/reverb|space/.test(target))
      return dirFor(
        { space: { reverb: 0.35 * sign, ambience: 0.3 * sign, dryness: -0.3 * sign } },
        less ? "Less reverb" : "More reverb",
        less ? "Pulling the reverb back — voice closer." : "More space around the voice."
      );
    if (/vocal|lead/.test(target))
      return dirFor(
        { vocal: { leadPresence: 0.4 * sign }, beatIntegration: { vocalForwardness: 0.35 * sign } },
        less ? "Vocal sits back" : "Vocal more forward",
        less ? "Sitting the vocal back into the beat a little." : "Bringing your vocal more forward."
      );
    if (/harmony/.test(target))
      return dirFor(
        { layers: { harmonies: 0.4 * sign } },
        less ? "Harmonies back" : "Harmonies up",
        less ? "Harmonies tucked back." : "Harmonies up — they'll carry the chorus more."
      );
    if (/master|loud/.test(target))
      return plan({
        outcome: "execute",
        category: "mastering",
        reply: less ? "Easing the master back — cleaner, less pushed." : "Pushing the master a touch more, still clean.",
        actions: ctx.hasMaster
          ? [{ kind: "tweak", prompt: less ? "Ease the master loudness back, cleaner and less pushed" : "Push the master a touch louder, keep it clean", scope: "song", taskId: null, label: "Master adjustment" }]
          : [{ kind: "direction", direction: { dynamics: { punch: 0.3 * sign }, sourcePrompt: original.slice(0, 500) }, label: "Master direction" }],
        lastTarget,
      });
    return dirFor(
      { character: { polished: 0.25 * sign, energetic: 0.2 * sign } },
      less ? "Ease it back" : "A bit more",
      less ? "Easing it back a little." : "A bit more of that — noted for the next produce."
    );
  }
  if (followUp && !lastTarget) {
    return plan({
      outcome: "clarify",
      category: "mix",
      reply: "More of what, exactly? Point me at the part and I'll move it.",
      clarifyOptions: CLARIFY_FEEL,
    });
  }

  // A/B versions / save version — honest coaching
  if (/\ba\/?b\b|\bcompare versions\b|\bsave (this )?version\b|\bother version\b/.test(p)) {
    return plan({
      outcome: "coach",
      category: "session",
      reply:
        "Each produce and tweak keeps its own version, and undo takes you back one step — that's your A/B. I can't play two versions side by side from chat, but tell me which version you liked and what changed, and I'll steer back to it.",
      suggestions: ["Undo that", "Produce it", "What's missing?"],
      lastTarget: "versions",
    });
  }

  // Mix / feel / console-local — choose ONE lane, explain which:
  // daw = monitor/track-local now, direction = next produce,
  // tweak = rendered master when produced or explicitly "final".
  const explicitFinal = /\b(final|master|print|rendered|in the mixdown)\b/.test(p);
  const localIntent =
    /\b(mute|unmute|solo|pan|play|pause|go to|jump to|seek|color|colour|choir|arm|select|open fx|fade|telephone|louder|quieter|turn up|turn down|this track)\b/.test(p) ||
    (/\b(reverb|delay|warmer|clearer|brighter|darker|eq|compress|width|wider)\b/.test(p) && trackNamed(p, ctx));

  if (localIntent && !explicitFinal) {
    const actions = dawActionsFor(p, ctx);
    if (actions.length) {
      const targetWord = /\bchorus\b/.test(p)
        ? "chorus"
        : /\bharmony\b/.test(p)
          ? "harmony"
          : /\bbeat\b/.test(p)
            ? "beat"
            : /\breverb\b/.test(p)
              ? "reverb"
              : "vocal";
      return plan({
        outcome: "execute",
        category: /\bplay|pause|go to|jump|seek\b/.test(p) ? "session" : "mix",
        reply: `Done in the Console: ${actions.map((a) => a.label).join(", ")}. That's your monitor mix right now — say "produce it" when you want it baked into the song.`,
        actions: actions.map((a) => ({ kind: "daw" as const, action: a, label: a.label })),
        lastTarget: targetWord,
      });
    }
  }

  const feel = feelDirection(p, original);
  const feelMatched = feel.matched.length > 0;
  const musicWords = /\b(vocal|voice|beat|chorus|verse|song|mix|reverb|delay|harmony|ad-libs|bass|drums|master|produce|hook|lyrics|groove|bounce|empty|emotional|slap|sweet)\b/.test(p);

  if (feelMatched) {
    const directionAction: ApChatAction = {
      kind: "direction",
      direction: feel.direction,
      label: "Production direction",
    };
    const targetWord = /\bchorus\b/.test(p)
      ? "chorus"
      : /\breverb|space\b/.test(p)
        ? "reverb"
        : /\bharmony\b/.test(p)
          ? "harmony"
          : /\bbeat\b/.test(p)
            ? "beat"
            : "vocal";
    if (explicitFinal || (ctx.hasMaster && /\bslap|bigger|emotional|empty|better|hit harder\b/.test(p))) {
      return plan({
        outcome: "execute",
        category: "mix",
        reply: `${feel.summary.replace(/^Got it — /, "On the rendered song, I'll ")} That's a tweak render on the master, and I'll keep the same direction for re-produces. Undo works if you don't love it.`,
        actions: [
          {
            kind: "tweak",
            prompt: `Apply to the rendered song: ${original.slice(0, 300)}`,
            scope: "song",
            taskId: null,
            label: "Tweak the master",
          },
          directionAction,
        ],
        lastTarget: targetWord,
      });
    }
    return plan({
      outcome: "execute",
      category: "mix",
      reply: `${feel.summary} That shapes the next produce — say "produce it" and you'll hear it in the song.`,
      actions: [directionAction],
      lastTarget: targetWord,
    });
  }

  // Console parser fallback for anything local it recognizes
  const daw = dawActionsFor(p, ctx);
  if (daw.length && !/\b(why|how|what|should)\b/.test(p)) {
    return plan({
      outcome: "execute",
      category: "mix",
      reply: `Done in the Console: ${daw.map((a) => a.label).join(", ")}.`,
      actions: daw.map((a) => ({ kind: "daw" as const, action: a, label: a.label })),
      lastTarget: "vocal",
    });
  }

  // Open questions / creative judgement → model
  if (/\?$/.test(original) || /^(why|how|what|should|is|can you explain)\b/.test(p)) {
    return needsModel(
      musicWords ? "coaching" : "general",
      `Open question: "${original.slice(0, 200)}". Answer as a producer coach using the session context; offer a concrete next action.`
    );
  }
  if (musicWords) {
    return needsModel(
      "mix",
      `Producer request the rules did not match: "${original.slice(0, 200)}". Map it to allowlisted actions or coach honestly.`
    );
  }
  return needsModel(
    "general",
    `Unmatched message: "${original.slice(0, 200)}". Respond as AP the producer; steer back to the song with a concrete option.`
  );
}

const ACTIONABLE =
  /\b(make|add|bring|export|download|produce|unlock|mute|more|less|turn|give|write|create|generate|rename|undo|guide|fix|change|pan|solo|fade|build|drop|master|reverb|chorus|vocal|beat)\b/;

function splitMultiIntent(message: string): string[] | null {
  const protectedMsg = message.replace(/\bmix and master\b/i, "mixmaster");
  if (/\?$/.test(message.trim())) return null;
  const parts = protectedMsg
    .split(/\bthen\b|;|\band\b|,(?=\s*(?:make|add|bring|export|download|produce|unlock|mute|more|less|turn|give|write|create|guide|fix))/i)
    .map((s) => s.replace(/\bmixmaster\b/i, "mix and master").trim())
    .filter((s) => s.length > 1);
  if (parts.length < 2 || parts.length > 3) return null;
  const ok = parts.every((seg) => {
    const p = normalizeForRouting(seg);
    return ACTIONABLE.test(p) && p.split(/\s+/).length >= 2;
  });
  return ok ? parts : null;
}

/**
 * Route one artist message. Rule fast-path only — no LLM here.
 * `opts.lastTarget` carries the previous turn's target for follow-ups.
 */
export function routeChatMessage(
  message: string,
  ctx: ApChatContext,
  opts: RouteOptions = {}
): RouteResult {
  const lastTarget = opts.lastTarget ?? null;
  const original = (message || "").trim();

  // Pasted lyrics first — never split or parse them as commands.
  const paste = detectPastedLyrics(original);
  const lyricsPrefix = original.match(/^(?:save (?:these|my) lyrics|here are (?:the|my) lyrics)\s*:\s*/i);
  if (paste.isLyrics || (lyricsPrefix && original.length > 80)) {
    const lyrics = lyricsPrefix ? original.slice(lyricsPrefix[0].length) : original;
    const lines = lyrics.split(/\r?\n/).filter((l) => l.trim()).length;
    return {
      plan: makePlan(ctx, {
        outcome: "execute",
        category: "songwriting",
        reply: `Saved your lyrics (${lines} lines) to the session. Want me to structure them into verse/chorus, write a hook from the strongest line, or guide you recording them section by section?`,
        actions: [{ kind: "save_lyrics", lyrics: lyrics.slice(0, 8000), label: "Save lyrics" }],
        suggestions: ["Structure these lyrics", "Write a hook from this", "Guide my recording"],
        lastTarget: "lyrics",
      }),
    };
  }

  const segments = splitMultiIntent(original);
  if (segments) {
    const results = segments.map((seg) => routeSegment(seg, ctx, lastTarget, true));
    const model = results.find((r) => "needsModel" in r);
    if (model && "needsModel" in model) {
      // A split can break one intent into nonsense ("drop everything,
      // then bring it back" / "clone Drake and sing for me") — if the
      // whole message routes cleanly, prefer that over the model.
      const whole = routeSegment(original, ctx, lastTarget, false);
      if ("plan" in whole) return whole;
      return needsModel(model.category, `${model.hint} (part of a multi-intent message: "${original.slice(0, 200)}")`);
    }
    const plans = results.map((r) => ("plan" in r ? r.plan : null)).filter(Boolean) as ApChatPlan[];
    const actions = validateChatActions(plans.flatMap((pl) => pl.actions), ctx);
    const confirm = needsConfirmation(actions);
    const clarify = plans.find((pl) => pl.outcome === "clarify");
    const outcome: ApChatOutcome = confirm
      ? "plan"
      : actions.length
        ? "execute"
        : clarify
          ? "clarify"
          : plans[0]?.outcome || "coach";
    const reply = [...new Set(plans.map((pl) => pl.reply))].join(" ");
    return {
      plan: makePlan(ctx, {
        outcome,
        category: plans.find((pl) => pl.category !== "general")?.category || "general",
        reply,
        actions,
        clarifyOptions: clarify?.clarifyOptions,
        lastTarget: [...plans].reverse().find((pl) => pl.lastTarget)?.lastTarget ?? lastTarget,
      }),
    };
  }

  return routeSegment(original, ctx, lastTarget, false);
}
