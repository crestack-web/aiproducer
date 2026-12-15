"use client";

/**
 * AP Session share modal — Riffle-style Collaborate UI in AP Studio dark theme.
 * Copy link + email invite; roles: artist / producer / listener.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ApSession, ApSessionMember, ApSessionRole } from "@/lib/sessions/types";
import {
  INITIAL_VOICE_ROOM_STATE,
  SessionVoiceRoom,
  type VoiceRoomSnapshot,
} from "@/lib/sessions/voice-room";

type Props = {
  projectId: string;
  open: boolean;
  onClose: () => void;
  onOpen: () => void;
  transportPlaying?: boolean;
  transportPositionMs?: number;
  onFollowTransport?: (state: {
    playing: boolean;
    positionMs: number;
    revision: number;
  }) => void;
};

const brass = "#E7A961";
const border = "rgba(255,255,255,0.1)";
const muted = "rgba(245,240,232,0.55)";
const surface = "rgba(18,18,24,0.98)";
const text = "#F5F0E8";

function roleLabel(r: string) {
  if (r === "owner") return "Owner";
  if (r === "producer") return "Producer";
  if (r === "listener") return "Listener";
  return "Artist";
}

function roleHint(r: string) {
  if (r === "producer") return "Can edit session & invite";
  if (r === "listener") return "Can listen & chat";
  return "Can record & collaborate";
}

function initial(name: string) {
  const t = (name || "?").trim();
  return (t[0] || "?").toUpperCase();
}

function avatarColor(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const hues = [28, 200, 320, 160, 40, 280];
  const hue = hues[h % hues.length];
  return `hsl(${hue} 55% 42%)`;
}

export default function ApSessionsPanel({
  projectId,
  open,
  onClose,
  onOpen,
}: Props) {
  const [session, setSession] = useState<ApSession | null>(null);
  const [members, setMembers] = useState<
    (ApSessionMember & { display_name?: string | null; avatar_url?: string | null })[]
  >([]);
  const [myRole, setMyRole] = useState<ApSessionRole | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<"artist" | "producer" | "listener">("artist");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<"collaborate" | "chat">("collaborate");
  const [projectTitle, setProjectTitle] = useState("Project");
  const [voiceState, setVoiceState] = useState<VoiceRoomSnapshot>(INITIAL_VOICE_ROOM_STATE);
  const voiceRoomRef = useRef<SessionVoiceRoom | null>(null);
  const voiceJoinIdRef = useRef(0);
  const voiceOptOutRef = useRef(false);
  const membersRef = useRef(members);
  membersRef.current = members;

  const canInvite = myRole === "owner" || myRole === "producer" || myRole == null;

  const loadSession = useCallback(async () => {
    setErr(null);
    try {
      const listRes = await fetch(`/api/sessions?projectId=${projectId}`);
      const listJ = await listRes.json();
      if (!listRes.ok) {
        setErr(listJ.error || "Could not load sessions");
        return;
      }
      const sessions = (listJ.sessions || []) as ApSession[];
      const active = sessions.find((s) => s.status === "active") || sessions[0] || null;
      if (!active) {
        setSession(null);
        setMembers([]);
        return;
      }
      const det = await fetch(`/api/sessions/${active.id}`);
      const detJ = await det.json();
      if (!det.ok) {
        setErr(detJ.error || "Could not open session");
        return;
      }
      setSession(detJ.session || active);
      setMembers(detJ.members || []);
      setMyRole(detJ.myRole || null);
    } catch {
      setErr("Network error loading session");
    }
  }, [projectId]);

  const ensureSession = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const j = await res.json();
      if (!res.ok) {
        setErr(j.error || "Could not create session");
        return;
      }
      setSession(j.session);
      await loadSession();
    } finally {
      setBusy(false);
    }
  }, [projectId, loadSession]);

  const ensureInviteLink = useCallback(async () => {
    if (!session) return null;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/sessions/${session.id}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: inviteRole, expiresInHours: 168, maxUses: 50 }),
      });
      const j = await res.json();
      if (!res.ok) {
        setErr(typeof j.error === "string" ? j.error : "Could not create invite");
        return null;
      }
      const url = j.joinUrl || j.joinPath;
      setInviteUrl(url);
      return url as string;
    } finally {
      setBusy(false);
    }
  }, [session, inviteRole]);

  const copyLink = useCallback(async () => {
    setOkMsg(null);
    let url = inviteUrl;
    if (!url) {
      if (!session) {
        await ensureSession();
        return;
      }
      url = await ensureInviteLink();
    }
    if (!url) return;
    try {
      await navigator.clipboard?.writeText(url);
      setCopied(true);
      setOkMsg("Link copied — send it to your collaborator");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setOkMsg(url);
    }
  }, [inviteUrl, session, ensureSession, ensureInviteLink]);

  const sendEmailInvite = useCallback(async () => {
    const to = email.trim().toLowerCase();
    if (!to || !to.includes("@")) {
      setErr("Enter a valid email address");
      return;
    }
    if (!session) {
      await ensureSession();
      return;
    }
    setSending(true);
    setErr(null);
    setOkMsg(null);
    try {
      const res = await fetch(`/api/sessions/${session.id}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: inviteRole,
          expiresInHours: 168,
          maxUses: 20,
          invitedEmail: to,
          sendEmail: true,
        }),
      });
      const j = await res.json();
      if (!res.ok) {
        setErr(typeof j.error === "string" ? j.error : "Could not send invite");
        return;
      }
      if (j.joinUrl) setInviteUrl(j.joinUrl);
      setOkMsg(
        j.emailSent
          ? `Invite emailed to ${to}`
          : j.emailError
            ? `Link created, but email failed: ${j.emailError}`
            : `Invite created for ${to}`
      );
      setEmail("");
    } finally {
      setSending(false);
    }
  }, [email, session, inviteRole, ensureSession]);

  const joinVoice = useCallback(async (sessionId: string) => {
    const joinId = ++voiceJoinIdRef.current;
    voiceOptOutRef.current = false;
    const previous = voiceRoomRef.current;
    voiceRoomRef.current = null;
    if (previous) void previous.leave();
    setVoiceState({ ...INITIAL_VOICE_ROOM_STATE, phase: "joining" });

    try {
      const { createClient } = await import("@/lib/supabase/client");
      const supabase = createClient();
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (userError || !user) throw new Error("Sign in again to join voice chat.");
      if (joinId !== voiceJoinIdRef.current) return;
      const memberName = membersRef.current.find((member) => member.user_id === user.id)?.display_name;
      const room = new SessionVoiceRoom({
        supabase,
        sessionId,
        userId: user.id,
        displayName: memberName || user.email?.split("@")[0] || "Collaborator",
        onChange: (snapshot) => {
          if (joinId === voiceJoinIdRef.current) setVoiceState(snapshot);
        },
      });
      voiceRoomRef.current = room;
      await room.start();
      if (joinId !== voiceJoinIdRef.current) await room.leave();
    } catch (error) {
      if (joinId === voiceJoinIdRef.current) {
        setVoiceState({
          ...INITIAL_VOICE_ROOM_STATE,
          phase: "error",
          error: error instanceof Error ? error.message : "Could not join voice chat.",
        });
      }
    }
  }, []);

  const leaveVoice = useCallback(async () => {
    voiceOptOutRef.current = true;
    voiceJoinIdRef.current += 1;
    const room = voiceRoomRef.current;
    voiceRoomRef.current = null;
    setVoiceState({ ...INITIAL_VOICE_ROOM_STATE, phase: "closed" });
    if (room) await room.leave();
  }, []);

  useEffect(() => {
    if (open) voiceOptOutRef.current = false;
  }, [open]);

  useEffect(() => {
    if (!session || session.status !== "active" || voiceOptOutRef.current) return;
    void joinVoice(session.id);
    return () => {
      voiceJoinIdRef.current += 1;
      const room = voiceRoomRef.current;
      voiceRoomRef.current = null;
      if (room) void room.leave();
    };
    // Closing the modal must not tear down the active voice room.
  }, [session?.id, session?.status, joinVoice]);

  useEffect(() => {
    if (!open) return;
    setTab("collaborate");
    setErr(null);
    setOkMsg(null);
    void loadSession();
    fetch(`/api/projects/${projectId}`)
      .then((r) => r.json())
      .then((j) => {
        const p = j.project || j;
        if (p?.title) setProjectTitle(String(p.title));
      })
      .catch(() => {});
  }, [open, loadSession, projectId]);

  // Auto-create session when opening with none
  useEffect(() => {
    if (!open || busy || session) return;
    // soft auto-create after first load found none
  }, [open, busy, session]);

  const live = Boolean(session && session.status === "active");

  if (!open) {
    if (!live) return null;
    const voiceConnected = voiceState.phase === "connected";
    return (
      <div
        aria-live="polite"
        style={{
          position: "fixed",
          right: 14,
          bottom: "calc(82px + env(safe-area-inset-bottom))",
          zIndex: 70,
          display: "flex",
          alignItems: "center",
          gap: 8,
          maxWidth: "calc(100vw - 28px)",
          padding: "7px 8px 7px 12px",
          borderRadius: 999,
          border: `1px solid ${voiceConnected ? "rgba(52,211,153,0.3)" : border}`,
          background: surface,
          boxShadow: "0 12px 36px rgba(0,0,0,0.42)",
          color: text,
          fontFamily: "inherit",
        }}
      >
        <span style={{ width: 8, height: 8, borderRadius: 99, flexShrink: 0, background: voiceConnected ? "#34D399" : brass }} />
        <button
          type="button"
          onClick={onOpen}
          aria-label="Open live session chat"
          style={{ border: 0, background: "transparent", color: text, padding: "5px 2px", font: "inherit", fontSize: 12.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}
        >
          Session live · {voiceConnected ? (voiceState.muted ? "Muted" : "Voice on") : "Voice off"}
        </button>
        {voiceConnected && (
          <button
            type="button"
            onClick={() => voiceRoomRef.current?.setMuted(!voiceState.muted)}
            style={{ ...ghostBtn, width: "auto", margin: 0, padding: "7px 11px", borderRadius: 999, fontSize: 11.5, color: voiceState.muted ? "#F87171" : text }}
          >
            {voiceState.muted ? "Unmute" : "Mute"}
          </button>
        )}
      </div>
    );
  }

  const ROLE_OPTIONS = [
    {
      id: "artist" as const,
      label: "Artist",
      hint: "Records and collaborates",
      icon: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
    },
    {
      id: "producer" as const,
      label: "Producer",
      hint: "Edits the session and invites",
      icon: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
    },
    {
      id: "listener" as const,
      label: "Listener",
      hint: "Listens and chats",
      icon: "M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1v-5zM20 14h-3v6h2a1 1 0 0 0 1-1v-5z",
    },
  ];
  const roleTint = (r: string) =>
    r === "owner" ? brass : r === "producer" ? "#A78BFA" : r === "listener" ? "#7DD3FC" : "#34D399";
  const memberStatus = (m: ApSessionMember) => {
    if (m.is_recording) return { label: "Recording", color: "#F87171" };
    if (m.is_playing) return { label: "Listening", color: "#34D399" };
    const seen = m.last_seen_at ? Date.parse(m.last_seen_at) : 0;
    if (seen && Date.now() - seen < 2 * 60 * 1000) return { label: "Online", color: "#34D399" };
    return { label: "Away", color: "rgba(245,240,232,0.3)" };
  };
  const Icon = ({ d, size = 16, color = "currentColor" }: { d: string; size?: number; color?: string }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
  const Avatar = ({ name, seed, size = 40, ring }: { name: string; seed: string; size?: number; ring?: string }) => (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        background: `linear-gradient(140deg, ${avatarColor(seed)}, ${avatarColor(seed + "x")})`,
        display: "grid",
        placeItems: "center",
        fontWeight: 800,
        fontSize: Math.round(size * 0.38),
        color: "#fff",
        flexShrink: 0,
        boxShadow: ring ? `0 0 0 2px ${ring}` : undefined,
      }}
    >
      {initial(name)}
    </div>
  );
  const sectionTitle = (t: string, right?: React.ReactNode) => (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", margin: "0 0 10px" }}>
      <span style={{ fontSize: 12, fontWeight: 650, color: muted }}>{t}</span>
      {right}
    </div>
  );
  const shown = members.slice(0, 4);

  return (
    <div
      role="dialog"
      aria-modal
      aria-label="Collaborate"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 80,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        padding: "max(12px, env(safe-area-inset-top)) 8px max(8px, env(safe-area-inset-bottom))",
        background: "rgba(0,0,0,0.5)",
        backdropFilter: "blur(8px)",
        WebkitBackdropFilter: "blur(8px)",
      }}
      onClick={onClose}
    >
      <style>{`
        @keyframes apLivePulse { 0%,100% { opacity: 1; transform: scale(1) } 50% { opacity: .45; transform: scale(.8) } }
        @media (min-width: 640px) { .ap-collab-sheet { align-self: center; } }
        @media (prefers-reduced-motion: reduce) { .ap-live-dot { animation: none !important; } }
      `}</style>
      <div
        className="ap-collab-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(440px, 100%)",
          maxHeight: "min(90dvh, 760px)",
          overflow: "auto",
          borderRadius: 26,
          border: "1px solid rgba(255,255,255,0.08)",
          background: "linear-gradient(180deg, rgba(30,27,24,0.98) 0%, rgba(16,15,16,0.99) 38%)",
          boxShadow: "0 30px 90px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.06)",
          color: text,
          fontFamily: "inherit",
          position: "relative",
        }}
      >
        <div
          aria-hidden
          style={{
            position: "absolute",
            top: -80,
            left: "50%",
            transform: "translateX(-50%)",
            width: 320,
            height: 180,
            borderRadius: "50%",
            background: "radial-gradient(closest-side, rgba(231,169,97,0.22), transparent)",
            pointerEvents: "none",
          }}
        />

        {/* Header */}
        <div style={{ position: "relative", padding: "18px 18px 6px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "5px 10px",
                borderRadius: 999,
                fontSize: 11.5,
                fontWeight: 650,
                color: live ? "#34D399" : muted,
                background: live ? "rgba(52,211,153,0.1)" : "rgba(255,255,255,0.05)",
                border: `1px solid ${live ? "rgba(52,211,153,0.25)" : "rgba(255,255,255,0.08)"}`,
              }}
            >
              <span
                className="ap-live-dot"
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 999,
                  background: live ? "#34D399" : "rgba(245,240,232,0.35)",
                  animation: live ? "apLivePulse 2.4s ease-in-out infinite" : undefined,
                }}
              />
              {live ? "Session live" : "No session yet"}
            </span>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              style={{
                width: 34,
                height: 34,
                borderRadius: 999,
                border: "none",
                background: "rgba(255,255,255,0.07)",
                color: muted,
                display: "grid",
                placeItems: "center",
                cursor: "pointer",
              }}
            >
              <Icon d="M6 6l12 12M18 6 6 18" size={15} />
            </button>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 16 }}>
            <div style={{ display: "flex", flexShrink: 0 }}>
              {shown.length > 0 ? (
                shown.map((m, i) => (
                  <div key={m.id || m.user_id} style={{ marginLeft: i === 0 ? 0 : -12, zIndex: 10 - i }}>
                    <Avatar name={m.display_name || "Collaborator"} seed={String(m.user_id || i)} size={42} ring="#1a1816" />
                  </div>
                ))
              ) : (
                <div
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 999,
                    display: "grid",
                    placeItems: "center",
                    background: `linear-gradient(180deg, #FFB089, ${brass})`,
                    color: "#1A1208",
                  }}
                >
                  <Icon d="M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 8v6M22 11h-6" size={19} />
                </div>
              )}
              {members.length > 4 ? (
                <div style={{ marginLeft: -12, width: 42, height: 42, borderRadius: 999, background: "#2a2622", display: "grid", placeItems: "center", fontSize: 12, fontWeight: 700, color: muted, boxShadow: "0 0 0 2px #1a1816" }}>
                  +{members.length - 4}
                </div>
              ) : null}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 19, fontWeight: 750, letterSpacing: "-0.01em" }}>Collaborate</div>
              <div style={{ fontSize: 13, color: muted, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {projectTitle}
                {members.length > 0 ? ` · ${members.length} ${members.length === 1 ? "person" : "people"}` : ""}
              </div>
            </div>
          </div>

          {/* Tabs */}
          <div style={{ display: "flex", gap: 4, padding: 4, marginTop: 18, borderRadius: 14, background: "rgba(255,255,255,0.05)" }}>
            {(
              [
                ["collaborate", "People"],
                ["chat", "Session"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                aria-pressed={tab === id}
                style={{
                  flex: 1,
                  padding: "9px 12px",
                  borderRadius: 11,
                  border: "none",
                  background: tab === id ? "rgba(255,255,255,0.1)" : "transparent",
                  color: tab === id ? text : muted,
                  fontWeight: 650,
                  fontSize: 13,
                  cursor: "pointer",
                  fontFamily: "inherit",
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {tab === "collaborate" && (
          <div style={{ position: "relative", padding: "16px 18px 20px" }}>
            {!session ? (
              <div style={{ textAlign: "center", padding: "10px 6px 4px" }}>
                <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
                  {["Artist", "Producer", "You"].map((n, i) => (
                    <div key={n} style={{ marginLeft: i ? -14 : 0, zIndex: 3 - i }}>
                      <Avatar name={n} seed={n + "seed"} size={48} ring="#171514" />
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: 16, fontWeight: 700 }}>Make it a session</div>
                <p style={{ margin: "6px auto 18px", maxWidth: 300, fontSize: 13, color: muted, lineHeight: 1.5 }}>
                  Bring in artists and producers. They join with your link and work in the same Console.
                </p>
                <button type="button" disabled={busy} onClick={() => void ensureSession()} style={primaryBtn}>
                  {busy ? "Starting…" : "Start a session"}
                </button>
              </div>
            ) : (
              <>
                {sectionTitle("Invite as")}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8, marginBottom: 14 }}>
                  {ROLE_OPTIONS.map((r) => {
                    const on = inviteRole === r.id;
                    const tint = roleTint(r.id);
                    return (
                      <button
                        key={r.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setInviteRole(r.id);
                          setInviteUrl(null);
                        }}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-start",
                          gap: 8,
                          padding: "12px 10px",
                          borderRadius: 16,
                          border: `1px solid ${on ? tint + "77" : "rgba(255,255,255,0.07)"}`,
                          background: on ? `${tint}14` : "rgba(255,255,255,0.03)",
                          color: text,
                          cursor: "pointer",
                          textAlign: "left",
                          fontFamily: "inherit",
                        }}
                      >
                        <span style={{ width: 30, height: 30, borderRadius: 10, display: "grid", placeItems: "center", background: on ? `${tint}26` : "rgba(255,255,255,0.06)", color: on ? tint : muted }}>
                          <Icon d={r.icon} size={16} />
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 700 }}>{r.label}</span>
                        <span style={{ fontSize: 10.5, color: muted, lineHeight: 1.3 }}>{r.hint}</span>
                      </button>
                    );
                  })}
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: 5,
                    paddingLeft: 14,
                    borderRadius: 16,
                    border: "1px solid rgba(255,255,255,0.09)",
                    background: "rgba(0,0,0,0.28)",
                    marginBottom: 10,
                  }}
                >
                  <Icon d="M4 6h16v12H4zM4 7l8 6 8-6" size={16} color={muted} />
                  <input
                    type="email"
                    placeholder="Invite by email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    style={{ ...inputStyle, padding: "9px 4px", border: "none", background: "transparent", borderRadius: 0, fontSize: 16 }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void sendEmailInvite();
                    }}
                  />
                  <button
                    type="button"
                    disabled={sending || !canInvite || !email.trim()}
                    onClick={() => void sendEmailInvite()}
                    style={{
                      flexShrink: 0,
                      padding: "10px 14px",
                      borderRadius: 12,
                      border: "none",
                      background: `linear-gradient(180deg, #FFB089, ${brass})`,
                      color: "#1A1208",
                      fontWeight: 750,
                      fontSize: 13,
                      cursor: "pointer",
                      fontFamily: "inherit",
                      opacity: canInvite && email.trim() ? 1 : 0.5,
                    }}
                  >
                    {sending ? "Sending…" : "Send"}
                  </button>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "10px 10px 10px 14px",
                    borderRadius: 16,
                    border: "1px dashed rgba(231,169,97,0.3)",
                    background: "rgba(231,169,97,0.05)",
                  }}
                >
                  <Icon d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" size={16} color={brass} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 650 }}>Invite link</div>
                    <div style={{ fontSize: 11.5, color: muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {inviteUrl || `Joins as ${roleLabel(inviteRole).toLowerCase()} · valid for 7 days`}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void copyLink()}
                    style={{
                      flexShrink: 0,
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "9px 13px",
                      borderRadius: 12,
                      border: "1px solid rgba(255,255,255,0.1)",
                      background: copied ? "rgba(52,211,153,0.14)" : "rgba(255,255,255,0.06)",
                      color: copied ? "#34D399" : text,
                      fontWeight: 650,
                      fontSize: 12.5,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    <Icon d={copied ? "M5 12l5 5 9-10" : "M8 8h12v12H8zM4 16V4h12"} size={14} />
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, margin: "8px 2px 20px", fontSize: 11.5, color: muted }}>
                  <Icon d="M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3" size={12} />
                  Only people with your link or an invite can join
                </div>

                {sectionTitle(
                  "In this session",
                  <span style={{ fontSize: 11.5, color: muted }}>{members.length}</span>
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {members.length === 0 && (
                    <p style={{ margin: 0, fontSize: 13, color: muted }}>Only you so far. Send an invite above.</p>
                  )}
                  {members.map((m) => {
                    const name = m.display_name || "Collaborator";
                    const seed = String(m.user_id || name);
                    const st = memberStatus(m);
                    const tint = roleTint(m.role);
                    return (
                      <div
                        key={m.id || m.user_id}
                        style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 10px", borderRadius: 14, background: "rgba(255,255,255,0.03)" }}
                      >
                        <div style={{ position: "relative" }}>
                          <Avatar name={name} seed={seed} size={38} />
                          <span style={{ position: "absolute", right: -1, bottom: -1, width: 11, height: 11, borderRadius: 999, background: st.color, boxShadow: "0 0 0 2px #191715" }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 650, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {name}
                            {m.role === myRole && members.length === 1 ? " (you)" : ""}
                          </div>
                          <div style={{ fontSize: 11.5, color: muted }}>{st.label}</div>
                        </div>
                        <span style={{ fontSize: 11, fontWeight: 700, color: tint, padding: "4px 9px", borderRadius: 999, background: `${tint}18` }}>
                          {roleLabel(m.role)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {err && (
              <div style={{ marginTop: 14, padding: "10px 12px", borderRadius: 12, background: "rgba(248,113,113,0.1)", color: "#F87171", fontSize: 13 }}>{err}</div>
            )}
            {okMsg && (
              <div style={{ marginTop: 14, padding: "10px 12px", borderRadius: 12, background: "rgba(231,169,97,0.1)", color: brass, fontSize: 13, wordBreak: "break-all" }}>{okMsg}</div>
            )}
          </div>
        )}

        {tab === "chat" && (
          <div style={{ position: "relative", padding: "16px 18px 20px" }}>
            {session && (
              <div
                aria-live="polite"
                style={{
                  marginBottom: 14,
                  padding: 14,
                  borderRadius: 16,
                  border: `1px solid ${voiceState.phase === "connected" ? "rgba(52,211,153,0.24)" : "rgba(255,255,255,0.08)"}`,
                  background: voiceState.phase === "connected" ? "rgba(52,211,153,0.06)" : "rgba(255,255,255,0.03)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ width: 34, height: 34, borderRadius: 11, display: "grid", placeItems: "center", background: "rgba(52,211,153,0.12)", color: "#34D399" }}>
                    <Icon d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" size={17} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 750 }}>Voice chat</div>
                    <div style={{ fontSize: 11.5, color: muted, marginTop: 2 }}>
                      {voiceState.phase === "joining"
                        ? "Allow microphone access to join…"
                        : voiceState.phase === "connected"
                          ? voiceState.muted
                            ? "Muted — unmute when you want to talk."
                            : `Open mic — just speak. ${voiceState.connectedPeers} ${voiceState.connectedPeers === 1 ? "person" : "people"} connected.`
                          : "Talk hands-free with everyone in this session."}
                    </div>
                  </div>
                </div>
                {voiceState.error && (
                  <div style={{ marginTop: 10, fontSize: 12, lineHeight: 1.45, color: "#F87171" }}>{voiceState.error}</div>
                )}
                {voiceState.phase === "connected" || voiceState.phase === "joining" ? (
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 7, marginTop: 12 }}>
                    <button
                      type="button"
                      disabled={voiceState.phase === "joining"}
                      aria-pressed={voiceState.muted}
                      onClick={() => voiceRoomRef.current?.setMuted(!voiceState.muted)}
                      style={{ ...ghostBtn, padding: "9px 6px", borderRadius: 11, color: voiceState.muted ? "#F87171" : text, opacity: voiceState.phase === "joining" ? 0.5 : 1 }}
                    >
                      {voiceState.muted ? "Unmute" : "Mute"}
                    </button>
                    <button
                      type="button"
                      disabled={voiceState.phase === "joining"}
                      aria-pressed={voiceState.speakerMuted}
                      onClick={() => voiceRoomRef.current?.setSpeakerMuted(!voiceState.speakerMuted)}
                      style={{ ...ghostBtn, padding: "9px 6px", borderRadius: 11, color: text, opacity: voiceState.phase === "joining" ? 0.5 : 1 }}
                    >
                      {voiceState.speakerMuted ? "Speakers on" : "Speakers off"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void leaveVoice()}
                      style={{ ...ghostBtn, padding: "9px 6px", borderRadius: 11, color: "#F87171" }}
                    >
                      Leave
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void joinVoice(session.id)}
                    style={{ ...primaryBtn, marginTop: 12, padding: "10px 14px", fontSize: 13 }}
                  >
                    Join voice
                  </button>
                )}
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 14 }}>
              {[
                { k: "Status", v: live ? "Live" : session ? roleLabel(session.status) : "Not started", c: live ? "#34D399" : text },
                { k: "People", v: String(members.length), c: text },
                {
                  k: "Started",
                  v: session?.created_at
                    ? new Date(session.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                    : "—",
                  c: text,
                },
                { k: "Your role", v: myRole ? roleLabel(myRole) : "—", c: myRole ? roleTint(myRole) : text },
              ].map((x) => (
                <div key={x.k} style={{ padding: "12px 14px", borderRadius: 14, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.06)" }}>
                  <div style={{ fontSize: 11, color: muted, fontWeight: 600 }}>{x.k}</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: x.c, marginTop: 3 }}>{x.v}</div>
                </div>
              ))}
            </div>
            <p style={{ margin: 0, fontSize: 12.5, color: muted, lineHeight: 1.5 }}>
              Collaborators open your link, sign in or sign up, and land in this Console with their role.
            </p>
            {session && (
              <p style={{ margin: "10px 0 0", fontSize: 11.5, color: muted }}>
                Session <code style={{ color: brass }}>{session.id.slice(0, 8)}</code>
              </p>
            )}
            {session && myRole === "owner" && (
              <button
                type="button"
                style={{
                  ...ghostBtn,
                  marginTop: 18,
                  width: "100%",
                  borderRadius: 14,
                  border: "1px solid rgba(248,113,113,0.25)",
                  background: "rgba(248,113,113,0.08)",
                  color: "#F87171",
                  fontFamily: "inherit",
                }}
                onClick={async () => {
                  if (!session) return;
                  await leaveVoice();
                  await fetch(`/api/sessions/${session.id}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ status: "ended" }),
                  });
                  setSession(null);
                  setMembers([]);
                  setInviteUrl(null);
                  setOkMsg("Session ended");
                }}
              >
                End session
              </button>
            )}
            {okMsg && tab === "chat" && (
              <div style={{ marginTop: 12, fontSize: 13, color: brass }}>{okMsg}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  flex: 1,
  width: "100%",
  padding: "12px 14px",
  borderRadius: 999,
  border: `1px solid ${border}`,
  background: "rgba(0,0,0,0.35)",
  color: text,
  fontSize: 14,
  outline: "none",
};

const primaryBtn: React.CSSProperties = {
  width: "100%",
  padding: "12px 16px",
  borderRadius: 999,
  border: "none",
  background: `linear-gradient(180deg, #FFB089, ${brass})`,
  color: "#1A1208",
  fontWeight: 750,
  fontSize: 14,
  cursor: "pointer",
  fontFamily: "inherit",
};

const ghostBtn: React.CSSProperties = {
  padding: "10px 14px",
  borderRadius: 999,
  border: `1px solid ${border}`,
  background: "transparent",
  color: muted,
  fontWeight: 600,
  fontSize: 13,
  cursor: "pointer",
};
