/**
 * Guard for global Console keyboard shortcuts.
 *
 * Shortcuts must never hijack keys from focused interactive controls:
 * Space on a button activates it, arrows adjust sliders/selects, typing in
 * inputs/contenteditable is text editing, and menus/dialogs own their keys.
 * They only apply when focus is on the body / canvas / timeline surface.
 */

const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "[contenteditable]",
  '[role="button"]',
  '[role="slider"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="dialog"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
].join(", ");

type TargetLike = {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
  getAttribute?: (name: string) => string | null;
};

export function isInteractiveShortcutTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as TargetLike;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") {
    return true;
  }
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function") {
    try {
      return Boolean(el.closest(INTERACTIVE_SELECTOR));
    } catch {
      return false;
    }
  }
  return false;
}

type DocLike = {
  querySelector?: (selector: string) => unknown;
};

export function hasOpenModal(doc: unknown): boolean {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as DocLike;
  if (typeof d.querySelector !== "function") return false;
  try {
    return Boolean(
      d.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')
    );
  } catch {
    return false;
  }
}

/**
 * True when a global shortcut handler should ignore this keydown.
 * Escape is exempt so panels/modals can still be dismissed.
 */
export function shouldIgnoreConsoleShortcut(
  event: { key?: string; target?: unknown },
  doc?: unknown
): boolean {
  if (event.key === "Escape") return false;
  if (isInteractiveShortcutTarget(event.target)) return true;
  const resolvedDoc =
    doc ?? (typeof document !== "undefined" ? document : undefined);
  return hasOpenModal(resolvedDoc);
}
