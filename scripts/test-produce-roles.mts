/**
 * Pure role-resolution checks for Produce (no network / DB).
 * Run: npm run test:produce-roles
 */
import {
  resolveVocalRole,
  resolveLayerRole,
  isChoirTitle,
} from "../lib/ap-engine/roles";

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
  check("role_user_set generic type ignores section text", r2 === "lead", r2);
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

if (fails) {
  console.log(`${fails} failed`);
  process.exit(1);
}
console.log("all passed");
