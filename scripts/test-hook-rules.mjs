/**
 * Guard against invalid hook calls (React error #321): hooks must not be
 * called nested inside callbacks/conditions. A useEffect inside the Console
 * load() callback crashed /app/console on every visit (2026-12-22).
 * Heuristic: flag hook calls indented 8+ spaces that are not top-of-component
 * assignments. Top-level component hooks sit at 2-space indent in this repo.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const roots = ["components", "app", "lib"];
const hookCall = /^(\s{8,})(useEffect|useState|useMemo|useCallback|useRef|useContext|useReducer)\s*\(/;
const offenders = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "node_modules") walk(path);
    } else if (/\.(tsx|ts)$/.test(name)) {
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (hookCall.test(line)) offenders.push(`${path}:${i + 1}: ${line.trim()}`);
      });
    }
  }
}

for (const root of roots) walk(root);
assert.deepEqual(offenders, [], `nested hook calls found:\n${offenders.join("\n")}`);
console.log("test-hook-rules: no nested hook calls");
