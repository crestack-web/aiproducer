"use client";

/**
 * "What is this take?" — lets the artist say, after recording, what a take really is
 * (full song in one take, lead for a section, double, harmony, adlib, background).
 *
 * Writes recording_tasks.type + metadata.section_label / vocal_scope / role_user_set via
 * PATCH /api/recording-tasks/[id] (relabel-only request), so Produce treats it correctly.
 * Self-contained: no new dependencies, inline styles matching the Console palette.
 */

import React, { useEffect, useMemo, useState } from "react";

export type RelabelTaskType =
  | "lead"
  | "double"
  | "high_harmony"
  | "low_harmony"
  | "adlib"
  | "background"
  | "choir";

export type RelabelScope = "full_song" | "section";

export type RelabelChoice = {
  type: RelabelTaskType;
  vocalScope: RelabelScope;
  /** One-tap purpose chip: PATCH type only, section/scope stay as saved. */
  purposeOnly?: boolean;
  /** null = full song (no single section) */
  sectionLabel: string | null;
};

export const RELABEL_FALLBACK_SECTIONS = [
  "Intro",
  "Verse 1",
  "Pre-chorus",
  "Hook/Chorus",
  "Verse 2",
  "Bridge",
  "Outro",
];

const ROLE_NAMES: Record<RelabelTaskType, string> = {
  lead: "Lead",
  double: "Double",
  high_harmony: "Harmony",
  low_harmony: "Low harmony",
  adlib: "Adlib",
  background: "Background",
  choir: "Choir",
};

const WHOLE_SONG = "__whole_song__";

const C = {
  bg: "#0B0A0F",
  panel: "#16141C",
  line: "rgba(255,255,255,0.10)",
  text: "#F4F1EC",
  muted: "#9B96A3",
  accent: "#C17A12",
  error: "#F07167",
};

export function relabelRoleName(type: string | null | undefined): string {
  const t = String(type || "").toLowerCase() as RelabelTaskType;
  return ROLE_NAMES[t] || (type ? String(type).replace(/_/g, " ") : "Vocal");
}

/** Short confirmation shown after a successful relabel. */
export function relabelConfirmation(choice: RelabelChoice): string {
  const role = relabelRoleName(choice.type).toLowerCase();
  if (choice.vocalScope === "full_song") {
    return `Produce will treat this as the full song ${role}`;
  }
  if (choice.sectionLabel) {
    return `Produce will treat this as the ${choice.sectionLabel} ${role}`;
  }
  return `Produce will treat this as ${role}`;
}

/** PATCH the task with a relabel-only body. Returns the server title when available. */
export async function relabelTake(
  taskId: string,
  choice: RelabelChoice
): Promise<{ ok: true; title: string | null } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/recording-tasks/${taskId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        choice.purposeOnly
          ? { type: choice.type }
          : {
              type: choice.type,
              vocal_scope: choice.vocalScope,
              section_label: choice.vocalScope === "full_song" ? null : choice.sectionLabel,
            }
      ),
    });
    const j = (await res.json().catch(() => ({}))) as {
      task?: { title?: string | null } | null;
      error?: unknown;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: typeof j.error === "string" ? j.error : "Could not save what this take is",
      };
    }
    const title = j.task && typeof j.task.title === "string" ? j.task.title : null;
    return { ok: true, title };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not save what this take is" };
  }
}

type PickerOption = "full_song" | RelabelTaskType;

const PICKER_OPTIONS: { value: PickerOption; label: string }[] = [
  { value: "full_song", label: "Full song (one take)" },
  { value: "lead", label: "Lead" },
  { value: "double", label: "Double" },
  { value: "high_harmony", label: "Harmony" },
  { value: "low_harmony", label: "Low harmony" },
  { value: "adlib", label: "Adlib" },
  { value: "background", label: "Background" },
  { value: "choir", label: "Choir" },
];

export function RelabelTakePicker(props: {
  open: boolean;
  trackLabel: string;
  currentType?: string | null;
  currentSection?: string | null;
  currentScope?: string | null;
  sections: string[];
  busy?: boolean;
  error?: string | null;
  onSave: (choice: RelabelChoice) => void;
  onClose: () => void;
}) {
  const { open, trackLabel, currentType, currentSection, currentScope, busy, error, onSave, onClose } = props;

  const sectionList = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of props.sections) {
      const v = String(s || "").trim();
      if (!v || seen.has(v.toLowerCase())) continue;
      if (/^full song/i.test(v)) continue;
      seen.add(v.toLowerCase());
      out.push(v);
    }
    return out.length ? out : RELABEL_FALLBACK_SECTIONS;
  }, [props.sections]);

  const initialOption: PickerOption = useMemo(() => {
    if (currentScope === "full_song" && (!currentType || currentType === "lead")) return "full_song";
    const t = String(currentType || "").toLowerCase();
    const hit = PICKER_OPTIONS.find((o) => o.value === t);
    return hit ? hit.value : "lead";
  }, [currentType, currentScope]);

  const initialSection = useMemo(() => {
    if (currentScope === "full_song") return WHOLE_SONG;
    const cur = String(currentSection || "").trim();
    const hit = sectionList.find((s) => s.toLowerCase() === cur.toLowerCase());
    return hit || sectionList[0] || WHOLE_SONG;
  }, [currentSection, currentScope, sectionList]);

  const [option, setOption] = useState<PickerOption>(initialOption);
  const [section, setSection] = useState<string>(initialSection);

  useEffect(() => {
    if (open) {
      setOption(initialOption);
      setSection(initialSection);
    }
  }, [open, initialOption, initialSection]);

  if (!open) return null;

  function save() {
    if (option === "full_song") {
      onSave({ type: "lead", vocalScope: "full_song", sectionLabel: null });
      return;
    }
    if (section === WHOLE_SONG) {
      onSave({ type: option, vocalScope: "full_song", sectionLabel: null });
      return;
    }
    onSave({ type: option, vocalScope: "section", sectionLabel: section });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="What is this take?"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147483000,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        padding: 12,
        paddingBottom: "max(12px, env(safe-area-inset-bottom))",
        boxSizing: "border-box",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 420,
          maxHeight: "85dvh",
          overflowY: "auto",
          background: C.panel,
          color: C.text,
          border: `1px solid ${C.line}`,
          borderRadius: 16,
          padding: 16,
          boxSizing: "border-box",
          boxShadow: "0 18px 48px rgba(0,0,0,0.45)",
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 700 }}>What is this take?</div>
        <div style={{ fontSize: 12, color: C.muted, marginTop: 4, overflowWrap: "anywhere" }}>
          {trackLabel}
        </div>

        <div style={{ display: "grid", gap: 6, marginTop: 14 }}>
          {PICKER_OPTIONS.map((o) => {
            const on = option === o.value;
            return (
              <button
                key={o.value}
                type="button"
                disabled={busy}
                onClick={() => setOption(o.value)}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  minHeight: 44,
                  borderRadius: 10,
                  border: `1px solid ${on ? C.accent : C.line}`,
                  background: on ? "rgba(193,122,18,0.16)" : "transparent",
                  color: C.text,
                  fontSize: 14,
                  fontWeight: on ? 700 : 500,
                  cursor: busy ? "default" : "pointer",
                }}
              >
                {o.label}
              </button>
            );
          })}
        </div>

        {option !== "full_song" ? (
          <label style={{ display: "block", marginTop: 14, fontSize: 12, color: C.muted }}>
            Part of the song
            <select
              value={section}
              disabled={busy}
              onChange={(e) => setSection(e.target.value)}
              style={{
                display: "block",
                width: "100%",
                marginTop: 6,
                minHeight: 40,
                padding: "8px 10px",
                borderRadius: 10,
                border: `1px solid ${C.line}`,
                background: C.bg,
                color: C.text,
                fontSize: 14,
              }}
            >
              {sectionList.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
              <option value={WHOLE_SONG}>Whole song</option>
            </select>
          </label>
        ) : null}

        {error ? (
          <div style={{ marginTop: 10, fontSize: 12, color: C.error, overflowWrap: "anywhere" }}>{error}</div>
        ) : null}

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 16 }}>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            style={{
              padding: "10px 16px",
              borderRadius: 999,
              border: `1px solid ${C.line}`,
              background: "transparent",
              color: C.text,
              fontWeight: 600,
              cursor: busy ? "default" : "pointer",
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={save}
            style={{
              padding: "10px 16px",
              borderRadius: 999,
              border: "none",
              background: C.accent,
              color: C.bg,
              fontWeight: 700,
              cursor: busy ? "default" : "pointer",
              opacity: busy ? 0.7 : 1,
            }}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

export type RelabelTrackRow = {
  id: string;
  label: string;
  /** e.g. "Verse 1 - Lead" or "Full song - Lead" */
  description: string;
};

/** Sheet listing Console tracks, each with a "What is this take?" action. */
export function RelabelTracksSheet(props: {
  open: boolean;
  tracks: RelabelTrackRow[];
  onPick: (taskId: string) => void;
  onClose: () => void;
}) {
  const { open, tracks, onPick, onClose } = props;
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Takes"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147482900,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        padding: 12,
        paddingBottom: "max(12px, env(safe-area-inset-bottom))",
        boxSizing: "border-box",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 460,
          maxHeight: "80dvh",
          overflowY: "auto",
          background: C.panel,
          color: C.text,
          border: `1px solid ${C.line}`,
          borderRadius: 16,
          padding: 16,
          boxSizing: "border-box",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>Takes</div>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: "6px 12px",
              borderRadius: 999,
              border: `1px solid ${C.line}`,
              background: "transparent",
              color: C.text,
              cursor: "pointer",
            }}
          >
            Close
          </button>
        </div>
        <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
          Tell Produce what each take is.
        </div>
        {tracks.length === 0 ? (
          <div style={{ fontSize: 13, color: C.muted, marginTop: 14 }}>No tracks yet.</div>
        ) : (
          <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
            {tracks.map((t) => (
              <div
                key={t.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: "10px 12px",
                  border: `1px solid ${C.line}`,
                  borderRadius: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{t.label}</div>
                  <div style={{ fontSize: 12, color: C.muted, overflowWrap: "anywhere" }}>{t.description}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onPick(t.id)}
                  style={{
                    flexShrink: 0,
                    padding: "8px 12px",
                    minHeight: 36,
                    borderRadius: 999,
                    border: `1px solid ${C.accent}`,
                    background: "transparent",
                    color: C.text,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  What is this take?
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Non-blocking prompt shown when a new take is much longer than its part. */
export function LongTakePrompt(props: {
  open: boolean;
  sectionLabel: string;
  busy?: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const { open, sectionLabel, busy, onYes, onNo } = props;
  if (!open) return null;
  return (
    <div
      role="status"
      style={{
        position: "fixed",
        left: "50%",
        transform: "translateX(-50%)",
        bottom: "calc(max(12px, env(safe-area-inset-bottom)) + 72px)",
        zIndex: 2147482800,
        width: "min(440px, calc(100vw - 24px))",
        boxSizing: "border-box",
        background: C.panel,
        color: C.text,
        border: `1px solid ${C.accent}`,
        borderRadius: 14,
        padding: "12px 14px",
        fontFamily: "system-ui, sans-serif",
        boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
      }}
    >
      <div style={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>
        {`This take is longer than ${sectionLabel}. Is it the full song?`}
      </div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 10 }}>
        <button
          type="button"
          disabled={busy}
          onClick={onNo}
          style={{
            padding: "8px 14px",
            borderRadius: 999,
            border: `1px solid ${C.line}`,
            background: "transparent",
            color: C.text,
            fontWeight: 600,
            cursor: busy ? "default" : "pointer",
          }}
        >
          No
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onYes}
          style={{
            padding: "8px 14px",
            borderRadius: 999,
            border: "none",
            background: C.accent,
            color: C.bg,
            fontWeight: 700,
            cursor: busy ? "default" : "pointer",
            opacity: busy ? 0.7 : 1,
          }}
        >
          {busy ? "Saving…" : "Yes, full song"}
        </button>
      </div>
    </div>
  );
}

/** Small auto-hiding confirmation toast. */
export function RelabelToast(props: { message: string | null; onDone: () => void }) {
  const { message, onDone } = props;
  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(onDone, 3200);
    return () => window.clearTimeout(t);
  }, [message, onDone]);
  if (!message) return null;
  return (
    <div
      role="status"
      style={{
        position: "fixed",
        left: "50%",
        transform: "translateX(-50%)",
        top: "calc(max(12px, env(safe-area-inset-top)) + 8px)",
        zIndex: 2147483100,
        maxWidth: "calc(100vw - 24px)",
        boxSizing: "border-box",
        background: C.panel,
        color: C.text,
        border: `1px solid ${C.line}`,
        borderRadius: 999,
        padding: "8px 14px",
        fontSize: 13,
        fontFamily: "system-ui, sans-serif",
        boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
        overflowWrap: "anywhere",
      }}
    >
      {message}
    </div>
  );
}
