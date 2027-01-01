/**
 * AP Chat phrase bank — real things artists tell a producer, used as the
 * routing regression suite (scripts/test-ap-chat.mts). Expectations are
 * written against a produced session with beat/lead/harmony tracks unless
 * `stage` says otherwise. "needsModel" means the rule fast-path may hand
 * the turn to the model instead of answering itself.
 */
import type { ApChatActionKind, ApChatCategory, ApChatOutcome, ApChatStage } from "./types";

export type PhraseBankEntry = {
  phrase: string;
  category: ApChatCategory;
  expectOutcome?: ApChatOutcome | "needsModel";
  expectKind?: ApChatActionKind | "needsModel";
  /** Session stage the expectation assumes (default: produced). */
  stage?: ApChatStage;
  note?: string;
};

export const PHRASE_BANK: PhraseBankEntry[] = [
  // — Beat —
  { phrase: "Create an afrobeat beat", category: "beat", expectOutcome: "plan", expectKind: "generate_beat", stage: "no_beat" },
  { phrase: "Make me an amapiano beat, log drums and soft piano", category: "beat", expectOutcome: "plan", expectKind: "generate_beat", stage: "no_beat" },
  { phrase: "New beat, darker and slower, 92 bpm", category: "beat", expectOutcome: "plan", expectKind: "generate_beat" },
  { phrase: "Make the beat faster", category: "beat", expectOutcome: "plan", expectKind: "generate_beat", note: "tempo lives in the beat: new version, honest reply" },
  { phrase: "Change the key to F minor", category: "beat", expectOutcome: "plan", expectKind: "generate_beat" },
  { phrase: "More bounce in the drums", category: "beat", expectOutcome: "plan", expectKind: "generate_beat" },
  { phrase: "The bass is too much, I want it lighter", category: "beat", expectOutcome: "plan", expectKind: "generate_beat" },
  { phrase: "Switch it to gospel chords", category: "beat", expectOutcome: "plan", expectKind: "generate_beat" },
  { phrase: "Rework the chorus of the beat", category: "beat", expectOutcome: "plan", expectKind: "generate_beat", note: "editSection=chorus" },
  { phrase: "Abeg make am sweet, gbedu wey go scatter party", category: "beat", expectOutcome: "plan", expectKind: "generate_beat", stage: "no_beat", note: "Pidgin beat request" },

  // — Songwriting —
  { phrase: "Write me a hook about Lagos nights", category: "songwriting", expectOutcome: "needsModel" },
  { phrase: "Give me a second verse", category: "songwriting", expectOutcome: "needsModel" },
  { phrase: "Write an outro for this song", category: "songwriting", expectOutcome: "needsModel" },
  { phrase: "I need ad-lib ideas for the chorus", category: "songwriting", expectOutcome: "needsModel" },
  { phrase: "Help me finish this line: baby no dey do me like that", category: "songwriting", expectOutcome: "needsModel" },
  { phrase: "Make the song shorter, like 2 minutes", category: "songwriting", expectOutcome: "coach" },
  { phrase: "What should the title be?", category: "songwriting", expectOutcome: "needsModel" },

  // — Vocal production —
  { phrase: "Guide my recording", category: "vocal_production", expectKind: "vocal_guidance", stage: "beat_no_vocal" },
  { phrase: "What should I record first?", category: "vocal_production", expectKind: "vocal_guidance", stage: "beat_no_vocal" },
  { phrase: "Guide me on harmonies", category: "vocal_production", expectKind: "vocal_guidance" },
  { phrase: "How do I sing the double?", category: "vocal_production", expectKind: "vocal_guidance" },
  { phrase: "Add a full choir to my vocal", category: "vocal_production", expectOutcome: "execute", expectKind: "daw" },
  { phrase: "Too much autotune, make it natural", category: "vocal_production", expectKind: "tweak" },
  { phrase: "Fix my timing, the lead is dragging", category: "vocal_production", expectKind: "tweak" },
  { phrase: "Remove the breaths between lines", category: "vocal_production", expectKind: "tweak" },
  { phrase: "The s sounds are harsh, de-ess it", category: "vocal_production", expectKind: "tweak" },
  { phrase: "My take is completely off key, fix every note perfectly", category: "vocal_production", expectOutcome: "cant", note: "beyond tune: re-sing alternative" },

  // — Arrangement —
  { phrase: "Mute the beat before the chorus", category: "arrangement", expectOutcome: "execute", expectKind: "daw" },
  { phrase: "Drop everything out before the hook, then bring it back", category: "arrangement", expectKind: "daw" },
  { phrase: "Build into the chorus", category: "arrangement", expectKind: "direction" },
  { phrase: "Add a riser before the drop", category: "arrangement", expectKind: "direction" },
  { phrase: "Fade the vocal out at the end", category: "arrangement", expectKind: "daw" },
  { phrase: "Telephone effect on the verse", category: "arrangement", expectKind: "daw" },
  { phrase: "Silence before the last chorus for drama", category: "arrangement", expectKind: "direction" },

  // — Mix —
  { phrase: "Make my vocal louder", category: "mix", expectOutcome: "execute", expectKind: "daw" },
  { phrase: "The beat is swallowing my voice", category: "mix", expectKind: "direction" },
  { phrase: "More reverb on the lead", category: "mix", expectKind: "daw" },
  { phrase: "Too wet, bring my voice closer", category: "mix", expectKind: "direction" },
  { phrase: "Warmer and clearer vocal", category: "mix", expectKind: "daw" },
  { phrase: "It sounds muddy", category: "mix", expectKind: "direction" },
  { phrase: "Pan the harmony left", category: "mix", expectKind: "daw" },
  { phrase: "Make it wider", category: "mix", expectKind: "direction" },
  { phrase: "Sidechain feel, let the beat duck around my voice", category: "mix", expectKind: "direction" },
  { phrase: "Make it slap", category: "mix", expectKind: "tweak", note: "produced: rendered master tweak" },
  { phrase: "More emotional", category: "mix", expectKind: "direction" },
  { phrase: "Too empty, e no full", category: "mix", expectKind: "direction", note: "Pidgin-ish empty" },
  { phrase: "E no dey sweet", category: "mix", expectOutcome: "clarify", note: "Pidgin vague: one question, tappable options" },
  { phrase: "Make it better", category: "mix", expectOutcome: "clarify", stage: "unknown" },
  { phrase: "Make it better", category: "mix", expectKind: "direction", note: "produced: conservative direction, no dead clarify" },
  { phrase: "More reverv pls, small small", category: "mix", expectKind: "direction", note: "typo + Pidgin amount" },
  { phrase: "Bring the harmonies forward", category: "mix", expectKind: "direction" },
  { phrase: "Ad-libs should shine more", category: "mix", expectKind: "direction" },

  // — Mastering —
  { phrase: "Make the master louder for streaming", category: "mastering", expectKind: "tweak" },
  { phrase: "Is it loud enough for Spotify?", category: "mastering", expectOutcome: "needsModel" },
  { phrase: "Check how it sounds on phone speaker", category: "mastering", expectKind: "tweak" },
  { phrase: "The final is too quiet overall", category: "mastering", expectKind: "tweak" },

  // — Session —
  { phrase: "Produce it", category: "session", expectOutcome: "plan", expectKind: "produce", stage: "vocal_recorded" },
  { phrase: "Mix and master it now", category: "session", expectOutcome: "plan", expectKind: "produce", stage: "vocal_recorded" },
  { phrase: "Export WAV", category: "session", expectOutcome: "execute", expectKind: "download" },
  { phrase: "Download the mp3", category: "session", expectKind: "download" },
  { phrase: "Unlock the download", category: "session", expectOutcome: "plan", expectKind: "unlock_download", note: "test ctx for this entry is locked" },
  { phrase: "Undo that", category: "session", expectKind: "tweak_undo" },
  { phrase: "Rename the project to Lagos Nights", category: "session", expectKind: "rename_project" },
  { phrase: "Rename this track to Lead V2", category: "session", expectKind: "daw" },
  { phrase: "Give me the stems", category: "session", expectOutcome: "cant", note: "honest + full-mix alternative" },
  { phrase: "Share a public link with my friend", category: "session", expectOutcome: "cant", note: "no public link from chat; download alternative" },
  { phrase: "Go to the chorus", category: "session", expectKind: "daw" },
  { phrase: "Solo the lead", category: "session", expectKind: "daw" },

  // — Coaching / questions —
  { phrase: "What's missing?", category: "coaching", expectOutcome: "needsModel", note: "produced: AP listens + answers from evidence, no generic checklist" },
  { phrase: "Is my chorus strong?", category: "coaching", expectOutcome: "needsModel", note: "produced: judged from listening notes" },
  { phrase: "Why does my vocal sound buried?", category: "coaching", expectOutcome: "needsModel", note: "producer judgement from listening/inventory, no canned checklist" },
  { phrase: "What do I do next?", category: "coaching", expectOutcome: "needsModel", note: "one next move from session state" },
  { phrase: "How many harmony layers should I record?", category: "coaching", expectOutcome: "needsModel" },
  { phrase: "Is it ready to release?", category: "coaching", expectOutcome: "needsModel", note: "verdict, not checklist" },
  { phrase: "@beat what do you think about the beat ??", category: "beat", expectOutcome: "needsModel", note: "opinion question: judge from listening, never a direction (thin-in-think regression)" },
  { phrase: "What do you think about the beat?", category: "beat", expectOutcome: "needsModel", note: "assessment only, no action" },
  { phrase: "Does the beat fit the lyrics?", category: "beat", expectOutcome: "needsModel", note: "fit judgement from beat listen + lyrics excerpt" },
  { phrase: "Is the beat good?", category: "beat", expectOutcome: "needsModel" },
  { phrase: "Your thoughts on the groove?", category: "beat", expectOutcome: "needsModel" },
  { phrase: "What do you think about making the chorus bigger?", category: "coaching", expectOutcome: "needsModel", note: "opinion about a proposed change is not the change" },

  // — Reference vibe / can't —
  { phrase: "Give it that Burna vibe, heavy bounce", category: "mix", expectKind: "direction", note: "reference vibe, not copying the artist" },
  { phrase: "Like Asake style but my own thing", category: "beat", expectKind: "direction" },
  { phrase: "Replace my voice with Wizkid's voice", category: "vocal_production", expectOutcome: "cant" },
  { phrase: "Clone Drake and sing my song for me", category: "vocal_production", expectOutcome: "cant" },
  { phrase: "Record a live band behind me", category: "arrangement", expectOutcome: "cant" },

  // — Take purpose identification —
  { phrase: "This take na harmony", category: "vocal_production", expectOutcome: "coach", note: "Pidgin: purpose is set via Takes panel chips, chat must not pretend it relabelled" },
  { phrase: "That take is the ad-lib", category: "vocal_production", expectOutcome: "coach" },
  { phrase: "This one is lead", category: "vocal_production", expectOutcome: "coach" },
  { phrase: "Which takes are unidentified?", category: "vocal_production", expectOutcome: "coach", note: "lists vocal tracks without a role from context" },
  { phrase: "Which takes you never identify?", category: "vocal_production", expectOutcome: "coach", note: "Pidgin 'never' = not yet" },

  { phrase: "How far", category: "general", expectOutcome: "coach", note: "Pidgin greeting, fact-aware" },
  // — Exact transcripts majnun reported (producer voice regression) —
  { phrase: "Why is the vocals sitting below the beat", category: "coaching", expectOutcome: "needsModel", note: "exact transcript: judgement from listening, never can't-hear/no-master" },
  { phrase: "what 's missing in this song ?", category: "coaching", expectOutcome: "needsModel", note: "exact transcript: verdict + weakest + one move" },
  { phrase: "I already record", category: "coaching", expectOutcome: "needsModel", note: "exact transcript: inventory fact, never 0 takes" },
  { phrase: "Make the chorus bigger", category: "mix", expectKind: "direction", note: "locked-in producer confirmation, no receipt language" },
  { phrase: "Make it slap", category: "mix", expectKind: "tweak", note: "produced: plain producer confirmation" },
  { phrase: "Guide me on harmonies", category: "vocal_production", expectKind: "vocal_guidance", note: "coaching through the glass, no guide narration" },

  // — Multi-intent / follow-ups —
  { phrase: "Make the chorus bigger and export the wav", category: "mix", expectKind: "download", note: "multi-intent decomposes" },
  { phrase: "More reverb and bring my vocal forward", category: "mix", expectKind: "direction" },
  { phrase: "Produce it and unlock the download", category: "session", expectOutcome: "plan", expectKind: "produce", stage: "vocal_recorded", note: "one confirmation for both spends" },
];
