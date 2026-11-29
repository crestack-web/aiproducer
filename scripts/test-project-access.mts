import assert from "node:assert/strict";
import { roleMeets, strongestRole } from "../lib/sessions/role-access.ts";

const cases: [string, string, boolean][] = [
  ["owner", "owner", true], ["owner", "edit", true],
  ["producer", "view", true], ["producer", "record", true], ["producer", "edit", true], ["producer", "owner", false],
  ["artist", "view", true], ["artist", "record", true], ["artist", "edit", false], ["artist", "owner", false],
  ["listener", "view", true], ["listener", "record", false], ["listener", "edit", false], ["listener", "owner", false],
];
for (const [role, need, want] of cases) {
  assert.equal(roleMeets(role as never, need as never), want, `${role} -> ${need}`);
  console.log(`PASS  ${role} ${need} = ${want}`);
}
assert.equal(strongestRole(["listener", "producer", "artist"]), "producer");
assert.equal(strongestRole([]), null);
console.log("PASS  strongestRole");
console.log("All project access checks passed");
