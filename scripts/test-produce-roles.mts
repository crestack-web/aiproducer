/**
 * Pure role-resolution checks for Produce (no network / DB).
 * Run: npm run test:produce-roles
 */
import {
  resolveVocalRole,
  resolveLayerRole,
  isChoirTitle,
  syncedRelabelMetadata,
  envelopeIdenticalToLead,
  DEFAULT_ROLE_GAIN_DB,
  DEFAULT_ROLE_PAN,
  DEFAULT_ROLE_WIDTH,
  DEFAULT_ROLE_REVERB,
  ROLE_PRIORITY,
} from "../lib/ap-engine/roles";
import { stripDuplicateMetadata, DUPLICATE_STRIP_META_KEYS } from "../lib/console/duplicate-clips";

let fails = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name} ${detail}`);
  if (!cond) fails++;
}

// 1. full_song on an Intro task resolves to lead
{
  const r1 = resolveVocalRole("intro_vocal", "Intro", { fullSong: true });
  check("full_song intro_vocal -> lead (resolveVocalRole)", r1 === "lead", r1);
  const r2 = resolveLayerRole({ taskType: "intro_vocal", sectionLabel: "Intro", fullSong: true });
  check("full_song intro_vocal -> lead (resolveLayerRole)", r2 === "lead", r2);
  const r3 = resolveLayerRole({ taskType: "custom", sectionLabel: "Intro", fullSong: true });
  check("full_song generic type on Intro -> lead", r3 === "lead", r3);
  // A user-set non-lead type on a full-song take is respected
  const r4 = resolveLayerRole({ taskType: "double", sectionLabel: "Intro", fullSong: true, roleLocked: true });
  check("full_song + role_user_set double stays double", r4 === "double", r4);
}

// 2. Lead titled "Backing intro" with role_user_set stays lead
{
  const r = resolveLayerRole({ taskType: "lead", sectionLabel: "Backing intro", roleLocked: true });
  check("role_user_set lead 'Backing intro' stays lead", r === "lead", r);
  const r2 = resolveLayerRole({ taskType: "custom", sectionLabel: "Backing intro", roleLocked: true });
  check("role_user_set generic type ignores section text (unknown, not lead)", r2 === "unknown", r2);
}

// 3. A storage path containing "stack" does not demote a lead
{
  const layer = {
    taskType: "lead",
    sectionLabel: "Verse 1",
    pathHint: "users/u1/projects/p1/stack/take-01.wav",
  };
  const r = resolveLayerRole(layer);
  check("path with 'stack' does not demote lead", r === "lead", r);
  const generic = {
    taskType: "custom",
    sectionLabel: "Verse 1",
    pathHint: "users/u1/projects/p1/stacks/pad/take.wav",
  };
  const r2 = resolveLayerRole(generic);
  check("path never inspected for generic type", r2 !== "background", r2);
}

// 4. Whole-word matching
{
  const r1 = resolveLayerRole({ taskType: "custom", sectionLabel: "Ooh layer" });
  check("'Ooh layer' -> background", r1 === "background", r1);
  check("isChoirTitle('Ooh layer')", isChoirTitle("Ooh layer") === true);
  const r2 = resolveLayerRole({ taskType: "custom", sectionLabel: "Hooked" });
  check("'Hooked' -> not background", r2 !== "background", r2);
  check("isChoirTitle('Hooked') is false", isChoirTitle("Hooked") === false);
  check("isChoirTitle('choir_center') (underscore boundary)", isChoirTitle("choir_center") === true);
  check("isChoirTitle('Backingtrack') is false", isChoirTitle("Backingtrack") === false);
}

// 5. Explicit planner type wins over name guessing
{
  const r = resolveLayerRole({ taskType: "lead", sectionLabel: "Choir verse" });
  check("explicit lead titled 'Choir verse' stays lead", r === "lead", r);
  const r2 = resolveLayerRole({ taskType: "high_harmony", sectionLabel: "Ooh stack" });
  check("explicit high_harmony not forced to background", r2 === "harmony_high", r2);
}

// 6. Normal plans unchanged
{
  check("lead -> lead", resolveVocalRole("lead", "Verse 1") === "lead");
  check("double -> double", resolveVocalRole("double", "Chorus") === "double");
  check("background -> background", resolveVocalRole("background", "Chorus") === "background");
  check("intro_vocal (section scope) -> intro", resolveVocalRole("intro_vocal", "Intro") === "intro");
  check("low_harmony -> harmony_low", resolveVocalRole("low_harmony", "Chorus") === "harmony_low");
}

// 7. Unknown purpose resolves unknown, never full lead
{
  for (const t of ["custom", "audio", "instrumental", "transition", "vocal", "upload", "leed", "", null, undefined]) {
    const r = resolveVocalRole(t as string | null, "Verse 1");
    check(`unknown type ${JSON.stringify(t)} -> unknown`, r === "unknown", r);
  }
  check("missing task (null type, no section) -> unknown", resolveLayerRole({ taskType: null }) === "unknown");
  // Section stack cues still identify a generic take
  check("custom + 'Choir' section -> background", resolveLayerRole({ taskType: "custom", sectionLabel: "Choir" }) === "background");
  // Planned types unchanged
  check("harmony -> harmony_mid", resolveVocalRole("harmony", "Chorus") === "harmony_mid");
  check("high_harmony -> harmony_high", resolveVocalRole("high_harmony", "Chorus") === "harmony_high");
  check("call_response -> adlib", resolveVocalRole("call_response", "Chorus") === "adlib");
  check("hum -> background", resolveVocalRole("hum", "Chorus") === "background");
  check("spoken -> lead", resolveVocalRole("spoken", "Verse 1") === "lead");
  check("emotional_take -> lead", resolveVocalRole("emotional_take", "Chorus") === "lead");
  check("choir -> background", resolveVocalRole("choir", "Chorus") === "background");
  check("outro_vocal -> outro", resolveVocalRole("outro_vocal", "Outro") === "outro");
}

// 8. Unknown treatment defaults: ~double level, gentle, near-center
{
  check("unknown gain == double gain", DEFAULT_ROLE_GAIN_DB.unknown === DEFAULT_ROLE_GAIN_DB.double, String(DEFAULT_ROLE_GAIN_DB.unknown));
  check("unknown gain well under lead", DEFAULT_ROLE_GAIN_DB.unknown <= -6);
  check("unknown pan near center", Math.abs(DEFAULT_ROLE_PAN.unknown) <= 0.15, String(DEFAULT_ROLE_PAN.unknown));
  check("unknown width narrow", DEFAULT_ROLE_WIDTH.unknown <= 0.25, String(DEFAULT_ROLE_WIDTH.unknown));
  check("unknown reverb low", DEFAULT_ROLE_REVERB.unknown <= 0.15, String(DEFAULT_ROLE_REVERB.unknown));
  check("unknown priority least focal", ROLE_PRIORITY.unknown > ROLE_PRIORITY.outro);
}

// 9. Correction overrides inference: user-set lead/background stays
{
  check("user-set lead over choir title stays lead",
    resolveLayerRole({ taskType: "lead", sectionLabel: "Choir stack", roleLocked: true }) === "lead");
  check("user-set background over lead title stays background",
    resolveLayerRole({ taskType: "background", sectionLabel: "Lead verse", roleLocked: true }) === "background");
  check("user-set double on full-song stays double",
    resolveLayerRole({ taskType: "double", fullSong: true, roleLocked: true }) === "double");
  check("full-song without user choice is lead",
    resolveLayerRole({ taskType: "custom", fullSong: true }) === "lead");
}

// 10. Relabel metadata sync (pure mapping used by PATCH route)
{
  const bg = syncedRelabelMetadata("background", "Chorus", "section");
  check("relabel background production_type", bg.production_type === "BACKGROUND", bg.production_type);
  check("relabel background layer_role", bg.layer_role === "background");
  check("relabel background vocal_part", bg.vocal_part === "Backing", bg.vocal_part);
  check("relabel background parent section", bg.parent_section_label === "Chorus");
  check("relabel background category", bg.category === "production_layer");
  check("relabel background depends_on_lead", bg.depends_on_lead === true);
  const lead = syncedRelabelMetadata("lead", "Verse 1", "section");
  check("relabel lead production_type", lead.production_type === "LEAD");
  check("relabel lead category song_section", lead.category === "song_section");
  check("relabel lead depends_on_lead false", lead.depends_on_lead === false);
  const full = syncedRelabelMetadata("lead", "Verse 1", "full_song");
  check("full-song relabel clears parent section", full.parent_section_label === null);
  const harm = syncedRelabelMetadata("high_harmony", null, "section");
  check("relabel harmony vocal_part", harm.vocal_part === "Harmony");
  check("relabel no section -> parent null", harm.parent_section_label === null);
  const choir = syncedRelabelMetadata("choir", "Chorus", "section");
  check("relabel choir production_type", choir.production_type === "CHOIR");
  check("relabel choir vocal_part Backing", choir.vocal_part === "Backing");
}

// 11. Duplicate strip: role lock + scope do not carry over, type hint kept in metadata
{
  const stripped = stripDuplicateMetadata({
    role_user_set: true,
    role_user_set_at: "2026-12-24T00:00:00Z",
    vocal_scope: "full_song",
    production_type: "LEAD",
    section_label: "Chorus",
    console_clips: [{ id: "c1" }],
  });
  check("duplicate strips role_user_set", !("role_user_set" in stripped));
  check("duplicate strips role_user_set_at", !("role_user_set_at" in stripped));
  check("duplicate strips vocal_scope", !("vocal_scope" in stripped));
  check("duplicate strips console_clips", !("console_clips" in stripped));
  check("duplicate keeps production_type hint", stripped.production_type === "LEAD");
  check("duplicate keeps section_label", stripped.section_label === "Chorus");
  check("strip list includes role_user_set + vocal_scope",
    (DUPLICATE_STRIP_META_KEYS as readonly string[]).includes("role_user_set") &&
    (DUPLICATE_STRIP_META_KEYS as readonly string[]).includes("vocal_scope"));
}

// 12. Identical-audio guard: duplicated lead detected, real harmony not
{
  const SR = 48000;
  const mk = (fn: (t: number) => number) => {
    const n = SR * 4;
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = fn(i / SR);
      left[i] = v;
      right[i] = v;
    }
    return { left, right, sampleRate: SR };
  };
  // Phrase-like envelope: bursts with gaps
  const lead = mk((t) => (Math.floor(t * 2) % 2 === 0 ? 0.4 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) : 0));
  const dup = mk((t) => (Math.floor(t * 2) % 2 === 0 ? 0.4 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) : 0));
  const g1 = envelopeIdenticalToLead(dup, lead, 0);
  check("identical duplicate detected", g1.identical === true, `corr=${g1.correlation.toFixed(4)} ratio=${g1.rmsRatio.toFixed(3)}`);
  // Same rhythm, harmony pitch + softer: envelope similar but level differs -> not identical
  const harm = mk((t) => (Math.floor(t * 2) % 2 === 0 ? 0.18 * Math.sin(2 * Math.PI * 330 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) : 0));
  const g2 = envelopeIdenticalToLead(harm, lead, 0);
  check("softer harmony not flagged identical", g2.identical === false, `corr=${g2.correlation.toFixed(4)} ratio=${g2.rmsRatio.toFixed(3)}`);
  // Different phrasing entirely
  const other = mk((t) => 0.4 * Math.sin(2 * Math.PI * 196 * t) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.7 * t + 1)));
  const g3 = envelopeIdenticalToLead(other, lead, 0);
  check("different take not flagged identical", g3.identical === false, `corr=${g3.correlation.toFixed(4)}`);
}

if (fails) {
  console.log(`${fails} failed`);
  process.exit(1);
}
console.log("all passed");
