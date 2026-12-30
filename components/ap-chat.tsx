"use client";

/**
 * AP Chat — talk to AP like a real producer in session.
 *
 * One shared surface for Console dock + Booth done screen. The server
 * brain (/api/projects/[id]/chat) understands and plans; this component
 * renders the thread, confirmation cards (cost shown, nothing spends
 * without a tap), action receipts with undo, contextual suggestion
 * chips, and executes allowlisted client actions through the EXISTING
 * endpoints (tweak / produce / generate-beat / unlock / download /
 * vocals-guidance) so every quota/credit/entitlement check still applies.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApChatAction,
  ApChatPlan,
  ApChatSectionRef,
  ApChatTrackRef,
  ApChatTurn,
} from "@/lib/ap-chat/types";
import type { DawAction } from "@/lib/ap-engine/console-commands";
import {
  normalizeVocalsGuidanceParts,
  resolveVocalsGuidancePart,
  staticVocalsGuidance,
} from "@/lib/vocals-guidance/prompt";

type ChatResponse = {
  ok?: boolean;
  error?: string;
  plan?: ApChatPlan;
  executedLabels?: string[];
  context?: {
    stage?: string;
    suggestions?: string[];
    creditsBalance?: number | null;
    downloadUnlocked?: boolean;
  };
  turns?: ApChatTurn[];
};

type LocalMsg = {
  id: string;
  role: "user" | "ap";
  text: string;
  plan?: ApChatPlan;
  receipts?: string[];
  pendingConfirm?: boolean;
  error?: boolean;
};

export type ApChatProps = {
  projectId: string;
  tracks?: ApChatTrackRef[];
  sections?: ApChatSectionRef[];
  selectedTrackId?: string | null;
  onSelectTrack?: (id: string | null) => void;
  playbackMs?: number | null;
  /** Console only: execute local DAW actions. */
  onDawAction?: (action: DawAction) => void | Promise<void>;
  /** New master rendered (tweak) — Booth/Console refresh playback. */
  onMasterUrl?: (url: string) => void;
  /** Something server-side changed (produce started, beat, rename…). */
  onChanged?: () => void;
  compact?: boolean;
};

const GHOST_PHRASES = [
  "make the chorus bigger",
  "make my vocal louder",
  "more reverb on the chorus",
  "less autotune, keep it natural",
  "write me a hook about ",
  "what's missing in this song?",
  "is my chorus strong?",
  "produce it",
  "export the master as wav",
  "add ad-libs to the outro",
  "make it slap",
  "e no dey sweet, fix am",
  "warmer verse, bigger chorus",
  "clean the breaths and harsh S sounds",
  "make a new afrobeat beat at 105 bpm",
];

let msgSeq = 0;
const nextId = () => `m${++msgSeq}-${Date.now()}`;

export function ApChat({
  projectId,
  tracks = [],
  sections = [],
  selectedTrackId = null,
  onSelectTrack,
  playbackMs = null,
  onDawAction,
  onMasterUrl,
  onChanged,
  compact = false,
}: ApChatProps) {
  const [msgs, setMsgs] = useState<LocalMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("AP is thinking…");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [refLabel, setRefLabel] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pasteOffer, setPasteOffer] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const lastTargetRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const draftKey = `ap_chat_draft_${projectId}`;

  // Draft persistence — never lose typed words on navigation/refresh.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(draftKey);
      if (saved) setDraft(saved);
    } catch {
      /* private mode */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  useEffect(() => {
    try {
      if (draft) window.localStorage.setItem(draftKey, draft);
      else window.localStorage.removeItem(draftKey);
    } catch {
      /* ignore */
    }
  }, [draft, draftKey]);

  // Hydrate thread + stage suggestions from server (persisted transcript).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}/chat`);
        const j = (await res.json().catch(() => ({}))) as ChatResponse;
        if (cancelled || !res.ok) return;
        if (Array.isArray(j.turns) && j.turns.length) {
          setMsgs(
            j.turns.map((t) => ({
              id: nextId(),
              role: t.role,
              text: t.text,
              receipts: t.actionLabels?.length ? t.actionLabels : undefined,
            }))
          );
        }
        if (j.context?.suggestions?.length) setSuggestions(j.context.suggestions);
      } catch {
        /* chat still works without history */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs, busy]);

  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) || null;

  const ghost = useMemo(() => {
    const d = draft.trim().toLowerCase();
    if (d.length < 4) return null;
    const hit = GHOST_PHRASES.find(
      (p) => p.startsWith(d) && p.length > d.length
    );
    return hit ? hit.slice(d.length) : null;
  }, [draft]);

  const appendAp = useCallback((text: string, extra?: Partial<LocalMsg>) => {
    setMsgs((m) => [...m, { id: nextId(), role: "ap", text, ...extra }]);
  }, []);

  /** Execute one allowlisted client action via existing endpoints. */
  const executeAction = useCallback(
    async (action: ApChatAction, confirmed: boolean): Promise<string> => {
      switch (action.kind) {
        case "direction":
        case "rename_project":
        case "save_lyrics":
          return `Done: ${action.label}`;
        case "daw": {
          if (!onDawAction) return `Open Console to do: ${action.label}`;
          await onDawAction(action.action);
          return `Done: ${action.label}`;
        }
        case "tweak": {
          const res = await fetch(`/api/projects/${projectId}/tweak`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "tweak",
              prompt: action.prompt,
              scope: action.scope,
              task_id: action.taskId || null,
              playbackMs,
            }),
          });
          const j = await res.json().catch(() => ({}));
          if (j.needsClarification || j.needsVariationPick) {
            return j.interpret?.clarification || j.plain || "AP needs you to pick a direction first — ask again with a bit more detail.";
          }
          if (!res.ok || !j.ok) throw new Error(j.error || "Tweak failed");
          if (j.master_url && onMasterUrl) onMasterUrl(j.master_url as string);
          onChanged?.();
          return `Done: ${j.summary || action.label} (say “undo that” to revert)`;
        }
        case "tweak_undo": {
          const st = await fetch(`/api/projects/${projectId}/tweak`).then((r) =>
            r.json().catch(() => ({}))
          );
          const current = Number(st.currentVersion || 0);
          if (current <= 0) return "Nothing to undo yet.";
          const res = await fetch(`/api/projects/${projectId}/tweak`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "revert", version: current - 1 }),
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok || !j.ok) throw new Error(j.error || "Undo failed");
          if (j.master_url && onMasterUrl) onMasterUrl(j.master_url as string);
          onChanged?.();
          return "Done: reverted to the previous version.";
        }
        case "produce": {
          if (!confirmed) throw new Error("Produce needs your confirmation first.");
          const res = await fetch(`/api/projects/${projectId}/produce`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ confirm_credits: true }),
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error || "Produce could not start");
          onChanged?.();
          return "Done: producing now — I'll keep it in your Library when it's ready.";
        }
        case "generate_beat": {
          if (!confirmed) throw new Error("Beat generation needs your confirmation first.");
          const res = await fetch(`/api/projects/${projectId}/generate-beat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...action.params, billable: true }),
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error || j.message || "Beat generation could not start");
          onChanged?.();
          return "Done: making your beat — it will appear on the timeline when ready.";
        }
        case "unlock_download": {
          if (!confirmed) throw new Error("Unlock needs your confirmation first.");
          const res = await fetch(`/api/projects/${projectId}/unlock-with-credits`, {
            method: "POST",
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(
              j.error === "insufficient_credits"
                ? `Not enough credits — need ${j.required}, balance ${j.balance}.`
                : j.error || "Unlock failed"
            );
          }
          onChanged?.();
          return "Done: download unlocked. Say “export wav” and I'll fetch it.";
        }
        case "download": {
          window.open(
            `/api/projects/${projectId}/download?kind=master&format=${action.format}`,
            "_blank",
            "noopener"
          );
          return `Done: your ${action.format.toUpperCase()} download is starting.`;
        }
        case "vocal_guidance": {
          const res = await fetch(`/api/projects/${projectId}/vocals-guidance`);
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error || "Guidance unavailable");
          const want = resolveVocalsGuidancePart(action.part) || "lead";
          const parts = normalizeVocalsGuidanceParts(j);
          const hit = parts.find((p) => p.part === want);
          const guidance = hit || { part: want, ...staticVocalsGuidance()[want] };
          const label = want === "adlib" ? "Ad-lib" : want[0].toUpperCase() + want.slice(1);
          const steps = guidance.steps.map((s, i) => `${i + 1}. ${s}`).join(" ");
          return `${label} guidance: ${guidance.what} ${steps} Example: ${guidance.example}`.slice(0, 900);
        }
        default:
          return "That one isn't available yet.";
      }
    },
    [projectId, onDawAction, onMasterUrl, onChanged, playbackMs]
  );

  const runActions = useCallback(
    async (plan: ApChatPlan, confirmed: boolean): Promise<string[]> => {
      const receipts: string[] = [];
      for (const action of plan.actions) {
        setBusyLabel(`AP is working: ${action.label}…`);
        try {
          receipts.push(await executeAction(action, confirmed));
        } catch (e) {
          receipts.push(
            `Couldn't do “${action.label}”: ${e instanceof Error ? e.message : "failed"}`
          );
        }
      }
      return receipts;
    },
    [executeAction]
  );

  const send = useCallback(
    async (rawText?: string) => {
      const text = (rawText ?? draft).trim();
      if (!text || busy) return;
      setDraft("");
      setPasteOffer(null);
      setPickerOpen(false);
      setMsgs((m) => [...m, { id: nextId(), role: "user", text }]);
      setBusy(true);
      setBusyLabel("AP is thinking…");
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const res = await fetch(`/api/projects/${projectId}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            message: refLabel ? `[about: ${refLabel}] ${text}` : text,
            selectedTrackId,
            selectedSectionLabel: refLabel,
            playbackMs,
            tracks,
            sections,
            lastTarget: lastTargetRef.current,
          }),
        });
        const j = (await res.json().catch(() => ({}))) as ChatResponse;
        if (!res.ok || !j.plan) {
          throw new Error(j.error || "AP couldn't answer — try again.");
        }
        const plan = j.plan;
        if (plan.lastTarget !== undefined) lastTargetRef.current = plan.lastTarget;
        if (j.context?.suggestions?.length) setSuggestions(j.context.suggestions);
        else if (plan.suggestions?.length) setSuggestions(plan.suggestions);

        if (plan.needsConfirmation && plan.actions.length) {
          appendAp(plan.reply, { plan, pendingConfirm: true });
        } else if (plan.actions.length) {
          const receipts = await runActions(plan, false);
          appendAp(plan.reply, { plan, receipts });
        } else {
          appendAp(plan.reply, { plan });
        }
      } catch (e) {
        if ((e as Error)?.name === "AbortError") {
          appendAp("Stopped waiting. If AP already started a render, it will still finish in your Library.");
        } else {
          appendAp(e instanceof Error ? e.message : "Something went wrong — try again.", {
            error: true,
          });
        }
      } finally {
        setBusy(false);
        abortRef.current = null;
      }
    },
    [draft, busy, projectId, refLabel, selectedTrackId, playbackMs, tracks, sections, appendAp, runActions]
  );

  const confirmPlan = useCallback(
    async (msgId: string, plan: ApChatPlan) => {
      if (busy) return;
      setMsgs((m) =>
        m.map((x) => (x.id === msgId ? { ...x, pendingConfirm: false } : x))
      );
      setBusy(true);
      try {
        const receipts = await runActions(plan, true);
        appendAp("On it.", { receipts });
      } finally {
        setBusy(false);
      }
    },
    [busy, runActions, appendAp]
  );

  const cancelPlan = useCallback(
    (msgId: string) => {
      setMsgs((m) =>
        m.map((x) => (x.id === msgId ? { ...x, pendingConfirm: false } : x))
      );
      appendAp("No wahala — nothing spent, nothing changed. Tell me another direction.");
    },
    [appendAp]
  );

  function onPaste(e: React.ClipboardEvent) {
    const text = e.clipboardData.getData("text");
    const lines = text.split(/\n/).filter((l) => l.trim()).length;
    if (text.length > 180 && lines >= 4) {
      e.preventDefault();
      setPasteOffer(text.slice(0, 8000));
    }
  }

  function voiceInput() {
    const w = window as unknown as Record<string, unknown>;
    const Rec = (w.SpeechRecognition || w.webkitSpeechRecognition) as
      | (new () => {
          lang: string;
          interimResults: boolean;
          onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
          onend: (() => void) | null;
          start: () => void;
        })
      | undefined;
    if (!Rec) return;
    const rec = new Rec();
    rec.lang = "en-NG";
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (e) => {
      const t = e.results?.[0]?.[0]?.transcript || "";
      if (t) setDraft((d) => (d ? `${d} ${t}` : t));
    };
    rec.onend = () => setListening(false);
    rec.start();
  }
  const voiceSupported =
    typeof window !== "undefined" &&
    Boolean(
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition
    );

  const refs = [
    ...tracks.map((t) => ({ id: t.id, label: t.label, kind: "track" as const })),
    ...sections.map((s) => ({ id: s.id, label: s.label, kind: "section" as const })),
  ];

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        flex: 1,
        color: "var(--ap-ink, #F4F1EC)",
        fontFamily: "var(--ap-sans, Inter, system-ui, sans-serif)",
      }}
    >
      {/* Thread */}
      <div
        ref={scrollRef}
        aria-live="polite"
        style={{
          overflowY: "auto",
          minHeight: compact ? 120 : 160,
          maxHeight: compact ? 320 : "46dvh",
          padding: "4px 2px 10px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          overscrollBehavior: "contain",
        }}
      >
        {msgs.length === 0 && (
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--ap-muted,#9B96A3)" }}>
            Tell AP like you&apos;d tell a producer in session —{" "}
            <em>“make chorus bigger, vocal louder”</em>, <em>“write me a hook”</em>,{" "}
            <em>“e no dey sweet, fix am”</em>. AP does the work, or tells you honestly
            what only you can do.
          </p>
        )}
        {msgs.map((m) => (
          <div
            key={m.id}
            style={{
              alignSelf: m.role === "user" ? "flex-end" : "flex-start",
              maxWidth: "92%",
              padding: "10px 13px",
              borderRadius: m.role === "user" ? "18px 18px 6px 18px" : "18px 18px 18px 6px",
              background:
                m.role === "user"
                  ? "linear-gradient(180deg,#FFB089,#E7A961)"
                  : "var(--ap-surface-2, rgba(255,255,255,.09))",
              color: m.role === "user" ? "#1A1208" : "var(--ap-ink,#F4F1EC)",
              fontSize: 14,
              lineHeight: 1.5,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              boxShadow: "0 4px 18px rgba(0,0,0,.25)",
            }}
          >
            {m.role === "ap" && (
              <strong
                style={{
                  display: "block",
                  fontFamily: "var(--ap-serif, Fraunces, Georgia, serif)",
                  fontSize: 12,
                  letterSpacing: ".04em",
                  color: "var(--ap-brass,#E7A961)",
                  marginBottom: 3,
                }}
              >
                AP
              </strong>
            )}
            <span style={m.error ? { color: "var(--ap-danger,#F87171)" } : undefined}>
              {m.text}
            </span>

            {m.receipts && m.receipts.length > 0 && (
              <div style={{ marginTop: 8, display: "grid", gap: 4 }}>
                {m.receipts.map((r, i) => (
                  <div
                    key={i}
                    style={{
                      fontSize: 12,
                      color: "var(--ap-mint,#7BEBD4)",
                      background: "rgba(123,235,212,.08)",
                      borderRadius: 10,
                      padding: "6px 9px",
                    }}
                  >
                    ✓ {r}
                  </div>
                ))}
              </div>
            )}

            {m.pendingConfirm && m.plan && (
              <div
                style={{
                  marginTop: 10,
                  borderRadius: 14,
                  padding: "11px 12px",
                  background: "rgba(231,169,97,.10)",
                  boxShadow: "inset 0 0 0 1px rgba(231,169,97,.35)",
                }}
              >
                <strong style={{ fontSize: 13 }}>Before I run this:</strong>
                <ul style={{ margin: "6px 0", paddingLeft: 18, fontSize: 13 }}>
                  {m.plan.actions.map((a, i) => (
                    <li key={i}>{a.label}</li>
                  ))}
                </ul>
                {m.plan.cost && (
                  <p style={{ margin: "4px 0 10px", fontSize: 12, color: "var(--ap-muted,#9B96A3)" }}>
                    {m.plan.cost.note}
                  </p>
                )}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    disabled={busy || m.plan.cost?.affordable === false}
                    onClick={() => void confirmPlan(m.id, m.plan!)}
                    style={{
                      minHeight: 44,
                      padding: "10px 18px",
                      borderRadius: 999,
                      border: "none",
                      background: "var(--ap-cta, linear-gradient(180deg,#FFB089,#E7A961))",
                      color: "#1A1208",
                      fontWeight: 800,
                      fontSize: 14,
                      cursor: "pointer",
                      opacity: m.plan.cost?.affordable === false ? 0.45 : 1,
                    }}
                  >
                    {m.plan.cost?.affordable === false
                      ? "Not enough credits"
                      : m.plan.cost && m.plan.cost.credits > 0
                        ? `Confirm · ${m.plan.cost.credits} credits`
                        : "Confirm"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => cancelPlan(m.id)}
                    style={{
                      minHeight: 44,
                      padding: "10px 16px",
                      borderRadius: 999,
                      border: "none",
                      background: "rgba(255,255,255,.08)",
                      color: "inherit",
                      fontWeight: 700,
                      fontSize: 14,
                      cursor: "pointer",
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {m.plan?.clarifyOptions && m.plan.clarifyOptions.length > 0 && (
              <div style={{ marginTop: 9, display: "flex", gap: 6, flexWrap: "wrap" }}>
                {m.plan.clarifyOptions.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void send(o.send)}
                    style={{
                      minHeight: 40,
                      padding: "8px 13px",
                      borderRadius: 999,
                      border: "none",
                      background: "rgba(255,255,255,.09)",
                      color: "inherit",
                      fontSize: 13,
                      fontWeight: 650,
                      cursor: "pointer",
                    }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && (
          <div
            role="status"
            style={{
              alignSelf: "flex-start",
              fontSize: 13,
              color: "var(--ap-muted,#9B96A3)",
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <span aria-hidden="true" className="ap-chat-typing">●●●</span>
            {busyLabel}
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              style={{
                minHeight: 36,
                padding: "4px 12px",
                borderRadius: 999,
                border: "none",
                background: "rgba(255,255,255,.08)",
                color: "inherit",
                fontSize: 12,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Stop
            </button>
          </div>
        )}
      </div>

      {/* Suggestion chips — stage/context aware, quiet pills */}
      {suggestions.length > 0 && (
        <div
          style={{
            display: "flex",
            gap: 6,
            flexWrap: "wrap",
            padding: "2px 0 9px",
          }}
        >
          {suggestions.slice(0, 5).map((s) => (
            <button
              key={s}
              type="button"
              disabled={busy}
              onClick={() => void send(s)}
              style={{
                minHeight: 38,
                padding: "7px 12px",
                borderRadius: 999,
                border: "none",
                background: "rgba(255,255,255,.06)",
                color: "var(--ap-muted,#9B96A3)",
                fontSize: 12.5,
                fontWeight: 600,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {pasteOffer && (
        <div
          style={{
            marginBottom: 9,
            padding: "10px 12px",
            borderRadius: 14,
            background: "rgba(123,235,212,.08)",
            fontSize: 13,
          }}
        >
          <strong>Those look like lyrics.</strong> Want me to use them?
          <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
            <button type="button" style={chipBtn} onClick={() => void send(`Use these lyrics:\n${pasteOffer}`)}>
              Use as lyrics
            </button>
            <button
              type="button"
              style={chipBtn}
              onClick={() => void send(`Structure these lyrics into intro/verse/chorus and tell me what to record:\n${pasteOffer}`)}
            >
              Structure it
            </button>
            <button
              type="button"
              style={chipBtn}
              onClick={() => {
                setDraft(pasteOffer);
                setPasteOffer(null);
              }}
            >
              Keep editing
            </button>
          </div>
        </div>
      )}

      {pickerOpen && refs.length > 0 && (
        <div
          style={{
            marginBottom: 9,
            padding: 8,
            borderRadius: 16,
            background: "var(--ap-surface-2, rgba(255,255,255,.09))",
            boxShadow: "var(--ap-shadow, 0 8px 32px rgba(0,0,0,.35))",
            maxHeight: 180,
            overflowY: "auto",
          }}
        >
          <p style={{ margin: "2px 6px 7px", fontSize: 11, color: "var(--ap-muted,#9B96A3)", fontWeight: 700 }}>
            REFERENCE A TRACK OR SECTION
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {refs.map((r) => (
              <button
                key={`${r.kind}-${r.id}`}
                type="button"
                style={chipBtn}
                onClick={() => {
                  setRefLabel(r.label);
                  if (r.kind === "track") onSelectTrack?.(r.id);
                  setPickerOpen(false);
                  taRef.current?.focus();
                }}
              >
                @{r.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Composer — bold, clean, borderless, soft shadow */}
      <div
        style={{
          borderRadius: 26,
          background: "var(--ap-surface-2, rgba(255,255,255,.09))",
          boxShadow: "0 14px 44px rgba(0,0,0,.45)",
          padding: "10px 10px 8px 16px",
        }}
      >
        {(refLabel || selectedTrack) && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, paddingBottom: 6 }}>
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: "var(--ap-brass,#E7A961)",
                background: "rgba(231,169,97,.14)",
                borderRadius: 999,
                padding: "4px 10px",
              }}
            >
              @{refLabel || selectedTrack?.label}
            </span>
            <button
              type="button"
              aria-label="Clear reference"
              onClick={() => {
                setRefLabel(null);
                onSelectTrack?.(null);
              }}
              style={{
                width: 32,
                height: 32,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "var(--ap-muted,#9B96A3)",
                cursor: "pointer",
                fontSize: 15,
              }}
            >
              ×
            </button>
          </div>
        )}
        <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
          <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
            {ghost && (
              <div
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: "8px 0 auto 0",
                  fontSize: 16,
                  lineHeight: 1.45,
                  color: "transparent",
                  pointerEvents: "none",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                {draft}
                <span style={{ color: "var(--ap-faint,#8A8494)" }}>{ghost}</span>
              </div>
            )}
            <textarea
              ref={taRef}
              value={draft}
              rows={1}
              maxLength={4000}
              placeholder="Tell AP what to do…"
              aria-label="Tell AP what to do"
              onChange={(e) => {
                setDraft(e.target.value);
                const el = e.target;
                el.style.height = "auto";
                el.style.height = `${Math.min(132, el.scrollHeight)}px`;
                if (e.target.value.endsWith("@")) setPickerOpen(true);
              }}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.key === "Tab" && ghost) {
                  e.preventDefault();
                  setDraft(draft + ghost);
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  const coarse =
                    typeof window !== "undefined" &&
                    window.matchMedia?.("(pointer: coarse)").matches;
                  if (!coarse) {
                    e.preventDefault();
                    void send();
                  }
                }
              }}
              style={{
                width: "100%",
                boxSizing: "border-box",
                border: "none",
                outline: "none",
                background: "transparent",
                color: "var(--ap-ink,#F4F1EC)",
                fontSize: 16, // ≥16px: no iOS focus zoom
                lineHeight: 1.45,
                fontFamily: "inherit",
                resize: "none",
                padding: "8px 0",
                maxHeight: 132,
                touchAction: "manipulation",
              }}
            />
          </div>

          {refs.length > 0 && (
            <button
              type="button"
              aria-label="Reference a track or section"
              title="Reference a track or section"
              onClick={() => setPickerOpen((v) => !v)}
              style={roundBtn}
            >
              @
            </button>
          )}
          {voiceSupported && (
            <button
              type="button"
              aria-label="Voice input"
              title="Voice input"
              onClick={voiceInput}
              style={{
                ...roundBtn,
                color: listening ? "var(--ap-mint,#7BEBD4)" : undefined,
              }}
            >
              🎙
            </button>
          )}
          <button
            type="button"
            aria-label="Send to AP"
            disabled={busy || !draft.trim()}
            onClick={() => void send()}
            style={{
              width: 44,
              height: 44,
              borderRadius: 999,
              border: "none",
              flexShrink: 0,
              background:
                draft.trim() && !busy
                  ? "var(--ap-cta, linear-gradient(180deg,#FFB089,#E7A961))"
                  : "rgba(255,255,255,.10)",
              color: draft.trim() && !busy ? "#1A1208" : "rgba(255,255,255,.35)",
              fontSize: 18,
              fontWeight: 900,
              cursor: draft.trim() && !busy ? "pointer" : "default",
            }}
          >
            ↑
          </button>
        </div>
      </div>
      <p style={{ margin: "7px 4px 0", fontSize: 11, color: "var(--ap-faint,#8A8494)", lineHeight: 1.4 }}>
        AP confirms before anything that spends credits. Pidgin, slang, typos — no wahala.
      </p>
      <style>{`@keyframes apChatPulse{0%,100%{opacity:.25}50%{opacity:1}}.ap-chat-typing{animation:apChatPulse 1.1s ease-in-out infinite;letter-spacing:2px;color:var(--ap-brass,#E7A961)}`}</style>
    </div>
  );
}

const chipBtn: React.CSSProperties = {
  minHeight: 40,
  padding: "8px 13px",
  borderRadius: 999,
  border: "none",
  background: "rgba(255,255,255,.09)",
  color: "inherit",
  fontSize: 13,
  fontWeight: 650,
  cursor: "pointer",
  fontFamily: "inherit",
};

const roundBtn: React.CSSProperties = {
  width: 44,
  height: 44,
  borderRadius: 999,
  border: "none",
  background: "rgba(255,255,255,.07)",
  color: "var(--ap-muted,#9B96A3)",
  fontSize: 16,
  fontWeight: 800,
  cursor: "pointer",
  flexShrink: 0,
};
