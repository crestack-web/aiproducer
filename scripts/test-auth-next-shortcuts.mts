/**
 * Regression tests: invite/deep-link `next` preservation + Console shortcut
 * guard (P1 audit items 17/18).
 */
import assert from "node:assert/strict";
import { safeNextPath } from "../lib/return-path";
import {
  isInteractiveShortcutTarget,
  shouldIgnoreConsoleShortcut,
} from "../lib/keyboard-shortcut-guard";

// --- safeNextPath: query strings (invite tokens) survive ---
assert.equal(
  safeNextPath("/app/sessions/join?token=abc123"),
  "/app/sessions/join?token=abc123"
);
assert.equal(safeNextPath("/app/console/xyz?session=s1"), "/app/console/xyz?session=s1");
assert.equal(safeNextPath("/app"), "/app");
assert.equal(safeNextPath("/onboarding"), "/onboarding");
assert.equal(
  safeNextPath("/onboarding?next=%2Fapp%2Fsessions%2Fjoin%3Ftoken%3Dabc"),
  "/onboarding?next=%2Fapp%2Fsessions%2Fjoin%3Ftoken%3Dabc"
);

// --- safeNextPath: open-redirect attempts fall back ---
for (const evil of [
  "https://evil.example/app",
  "http://evil.example",
  "//evil.example/app",
  "/\\evil.example",
  "\\\\evil.example",
  "/app\\@evil.example",
  "javascript:alert(1)",
  "/auth?next=/app",
  "/api/projects",
  "/",
  "",
  "   ",
  null,
  undefined,
  42,
  "/app/\n/evil",
  "/app/\t",
]) {
  assert.equal(safeNextPath(evil), "/app", `rejects ${JSON.stringify(evil)}`);
}
assert.equal(safeNextPath(null, "/onboarding"), "/onboarding");

// --- shortcut guard: interactive targets own their keys ---
const el = (tagName: string, extra: Record<string, unknown> = {}) => ({
  tagName,
  isContentEditable: false,
  closest: () => null,
  ...extra,
});
for (const tag of ["BUTTON", "INPUT", "TEXTAREA", "SELECT"]) {
  assert.equal(isInteractiveShortcutTarget(el(tag)), true, `${tag} is interactive`);
}
assert.equal(
  isInteractiveShortcutTarget(el("DIV", { isContentEditable: true })),
  true,
  "contenteditable is interactive"
);
assert.equal(
  isInteractiveShortcutTarget(
    el("SPAN", { closest: (sel: string) => (sel.includes("button") ? {} : null) })
  ),
  true,
  "inside a button is interactive"
);
assert.equal(
  isInteractiveShortcutTarget(
    el("DIV", { closest: (sel: string) => (sel.includes("slider") ? {} : null) })
  ),
  true,
  "slider role is interactive"
);
assert.equal(isInteractiveShortcutTarget(el("BODY")), false, "body is not interactive");
assert.equal(isInteractiveShortcutTarget(el("CANVAS")), false, "canvas is not interactive");
assert.equal(isInteractiveShortcutTarget(null), false);

// --- shouldIgnoreConsoleShortcut: modal + Escape exemption ---
const noModal = { querySelector: () => null };
const modal = { querySelector: () => ({}) };
assert.equal(
  shouldIgnoreConsoleShortcut({ key: " ", target: el("BUTTON") }, noModal),
  true,
  "Space on a focused button is not a shortcut"
);
assert.equal(
  shouldIgnoreConsoleShortcut({ key: " ", target: el("BODY") }, noModal),
  false,
  "Space on body toggles playback"
);
assert.equal(
  shouldIgnoreConsoleShortcut({ key: "Backspace", target: el("BODY") }, modal),
  true,
  "shortcuts ignored while a modal is open"
);
assert.equal(
  shouldIgnoreConsoleShortcut({ key: "Escape", target: el("BUTTON") }, modal),
  false,
  "Escape still dismisses"
);

console.log("test-auth-next-shortcuts: all checks passed");
