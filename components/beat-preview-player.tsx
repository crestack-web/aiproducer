"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTheme } from "@/lib/theme";
import { ArtistAvatar } from "@/components/artist-avatar";


export function IconPlay({ size = 18, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden>
      <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14Z" />
    </svg>
  );
}

export function IconPause({ size = 18, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden>
      <rect x="6" y="5" width="4" height="14" rx="1.2" />
      <rect x="14" y="5" width="4" height="14" rx="1.2" />
    </svg>
  );
}

export function IconSkipBack({ size = 18, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M11 12 19 6v12l-8-6Z" fill={color} />
      <path d="M5 6v12" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function IconSkipFwd({ size = 18, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M13 12 5 6v12l8-6Z" fill={color} />
      <path d="M19 6v12" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function formatAudioTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

type UseBeatAudioOptions = {
  onError?: (message: string) => void;
};

/** Single shared Audio element for list beat previews (Studio / Library). */
export function useBeatAudio(opts?: UseBeatAudioOptions) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [urls, setUrls] = useState<Record<string, string>>({});
  /** Track stays selected when paused (for mini player). */
  const [activeId, setActiveId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [trackMeta, setTrackMeta] = useState<{
    title: string;
    subtitle?: string;
    seed?: string;
  } | null>(null);
  const rafRef = useRef<number | null>(null);
  const playingIdRef = useRef<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const loadingIdRef = useRef<string | null>(null);
  const onErrorRef = useRef(opts?.onError);
  /** Bumped by every play / pause / stop so stale async play() calls can't restart audio. */
  const playTokenRef = useRef(0);
  onErrorRef.current = opts?.onError;

  useEffect(() => {
    playingIdRef.current = playingId;
  }, [playingId]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    loadingIdRef.current = loadingId;
  }, [loadingId]);

  const stopRaf = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startRaf = useCallback(() => {
    stopRaf();
    const tick = () => {
      const a = audioRef.current;
      if (a && !a.paused) {
        setCurrentTime(a.currentTime);
        if (Number.isFinite(a.duration) && a.duration > 0) setDuration(a.duration);
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [stopRaf]);

  useEffect(() => {
    return () => {
      stopRaf();
      try {
        audioRef.current?.pause();
      } catch {
        /* ignore */
      }
    };
  }, [stopRaf]);

  const ensureUrl = useCallback(
    async (projectId: string): Promise<string | null> => {
      const key = `beat:${projectId}`;
      if (urls[key] || urls[projectId]) return urls[key] || urls[projectId];
      const res = await fetch(`/api/projects/${projectId}/beat`);
      if (!res.ok) return null;
      const j = await res.json();
      const url = typeof j.audio_url === "string" ? j.audio_url : null;
      if (url) setUrls((prev) => ({ ...prev, [key]: url, [projectId]: url }));
      return url;
    },
    [urls]
  );

  /** Signed master URL for Library Songs playback (per job / version). */
  const ensureMasterUrl = useCallback(
    async (
      projectId: string,
      opts?: { jobId?: string; version?: number }
    ): Promise<string | null> => {
      const key = `master:${projectId}:${opts?.jobId || (opts?.version != null ? `v${opts.version}` : "latest")}`;
      if (urls[key]) return urls[key];
      const q = new URLSearchParams();
      if (opts?.jobId) q.set("jobId", opts.jobId);
      else if (opts?.version != null) q.set("version", String(opts.version));
      q.set("stream", "1");
      // Same-origin stream — avoids R2 CORS blocking <audio>
      const streamUrl = `/api/projects/${projectId}/master?${q.toString()}`;
      setUrls((prev) => ({ ...prev, [key]: streamUrl }));
      return streamUrl;
    },
    [urls]
  );

  const ensureAudio = useCallback(() => {
    if (!audioRef.current) {
      const a = new Audio();
      a.preload = "auto";
      a.addEventListener("ended", () => {
        setPlayingId(null);
        setIsPlaying(false);
        stopRaf();
        setCurrentTime(0);
      });
      a.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(a.duration) && a.duration > 0) setDuration(a.duration);
      });
      a.addEventListener("timeupdate", () => setCurrentTime(a.currentTime));
      // Keep UI state = real element state (no "shows Play while audio is still going").
      a.addEventListener("play", () => {
        if (!activeIdRef.current) {
          // Player was closed/stopped while a play was pending — never let it sound.
          a.pause();
          return;
        }
        setIsPlaying(true);
      });
      a.addEventListener("playing", () => {
        if (!activeIdRef.current) {
          a.pause();
          return;
        }
        setPlayingId(activeIdRef.current);
        setIsPlaying(true);
        setLoadingId(null);
      });
      a.addEventListener("pause", () => {
        setIsPlaying(false);
        setPlayingId(null);
      });
      a.addEventListener("error", () => {
        const code = a.error?.code;
        const msg =
          code === 2
            ? "Network error loading audio."
            : code === 4
              ? "Audio format not supported or file missing."
              : "Could not play this track.";
        onErrorRef.current?.(msg);
        setLoadingId(null);
        setPlayingId(null);
        setIsPlaying(false);
        stopRaf();
      });
      audioRef.current = a;
    }
    return audioRef.current;
  }, [stopRaf]);

  type TrackMetaInput = { title: string; subtitle?: string; seed?: string };

  const playWithResolver = useCallback(
    async (
      playId: string,
      resolveUrl: () => Promise<string | null>,
      meta?: TrackMetaInput
    ) => {
      const token = ++playTokenRef.current;
      try {
        const a = ensureAudio();
        // Same track playing → pause but keep mini player
        if (activeIdRef.current === playId && a && !a.paused) {
          a.pause();
          stopRaf();
          setPlayingId(null);
          setIsPlaying(false);
          return;
        }
        // Same track paused → resume
        if (activeIdRef.current === playId && a && a.paused && a.src) {
          await a.play();
          if (token !== playTokenRef.current || !activeIdRef.current) {
            a.pause();
            return;
          }
          setPlayingId(playId);
          setIsPlaying(true);
          startRaf();
          return;
        }
        setLoadingId(playId);
        if (meta) setTrackMeta(meta);
        // Select track immediately so mini / full player can open while loading
        setActiveId(playId);
        activeIdRef.current = playId;
        const url = await resolveUrl();
        if (token !== playTokenRef.current) return; // stopped / paused / switched while resolving
        setLoadingId(null);
        if (!url) {
          onErrorRef.current?.("Could not load this track for playback.");
          return;
        }
        if (activeIdRef.current && activeIdRef.current !== playId) a.pause();
        if (a.src !== url) {
          a.src = url;
          setCurrentTime(0);
          setDuration(0);
        }
        await a.play();
        if (token !== playTokenRef.current || activeIdRef.current !== playId) {
          a.pause();
          return;
        }
        setPlayingId(playId);
        setIsPlaying(true);
        startRaf();
      } catch (e) {
        if (token !== playTokenRef.current) return; // interrupted on purpose (pause/stop)
        setLoadingId(null);
        setPlayingId(null);
        setIsPlaying(false);
        stopRaf();
        onErrorRef.current?.(e instanceof Error ? e.message : "Playback failed");
      }
    },
    [ensureAudio, startRaf, stopRaf]
  );

  const toggle = useCallback(
    async (projectId: string, meta?: TrackMetaInput) => {
      await playWithResolver(projectId, () => ensureUrl(projectId), meta);
    },
    [playWithResolver, ensureUrl]
  );

  /** Play a produced master (Library Songs). playId should be unique per take. */
  const toggleMaster = useCallback(
    async (
      playId: string,
      projectId: string,
      opts?: { jobId?: string; version?: number; title?: string; subtitle?: string; seed?: string }
    ) => {
      const { jobId, version, title, subtitle, seed } = opts || {};
      await playWithResolver(
        playId,
        () => ensureMasterUrl(projectId, { jobId, version }),
        title
          ? { title, subtitle, seed: seed || title }
          : undefined
      );
    },
    [playWithResolver, ensureMasterUrl]
  );

  const pause = useCallback(() => {
    playTokenRef.current++;
    try {
      audioRef.current?.pause();
    } catch {
      /* ignore */
    }
    stopRaf();
    setLoadingId(null);
    setPlayingId(null);
    setIsPlaying(false);
  }, [stopRaf]);

  const resume = useCallback(async () => {
    const a = audioRef.current;
    const id = activeIdRef.current;
    if (!a || !id || !a.src) return;
    const token = ++playTokenRef.current;
    try {
      await a.play();
      if (token !== playTokenRef.current || activeIdRef.current !== id) {
        a.pause();
        return;
      }
      setPlayingId(id);
      setIsPlaying(true);
      startRaf();
    } catch (e) {
      if (token !== playTokenRef.current) return;
      onErrorRef.current?.(e instanceof Error ? e.message : "Playback failed");
    }
  }, [startRaf]);

  /** Play/pause button: decide from the real element, not possibly-stale React state. */
  const togglePause = useCallback(() => {
    const a = audioRef.current;
    if (a && (!a.paused || loadingIdRef.current)) pause();
    else void resume();
  }, [pause, resume]);

  const seek = useCallback(
    (seconds: number) => {
      const a = audioRef.current;
      // Allow seek while paused (active track in mini/full player)
      if (!a || (!playingIdRef.current && !activeIdRef.current)) return;
      if (!a.src) return;
      const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : duration;
      const next = Math.max(0, Math.min(dur > 0 ? dur : seconds, seconds));
      try {
        a.currentTime = next;
        setCurrentTime(next);
      } catch {
        /* ignore */
      }
    },
    [duration]
  );

  const skip = useCallback(
    (deltaSec: number) => {
      const a = audioRef.current;
      if (!a || (!playingIdRef.current && !activeIdRef.current)) return;
      if (!a.src) return;
      seek(a.currentTime + deltaSec);
    },
    [seek]
  );

  const stop = useCallback(() => {
    playTokenRef.current++;
    // Clear selection first (sync ref) so any pending play() is muted by the "play" guard.
    activeIdRef.current = null;
    loadingIdRef.current = null;
    const a = audioRef.current;
    if (a) {
      try {
        a.pause();
        // Unload the stream so nothing keeps buffering/playing in the background.
        a.removeAttribute("src");
        a.load();
      } catch {
        /* ignore */
      }
    }
    stopRaf();
    setLoadingId(null);
    setPlayingId(null);
    setIsPlaying(false);
    setActiveId(null);
    setTrackMeta(null);
    setCurrentTime(0);
    setDuration(0);
  }, [stopRaf]);

  const stopIfPlaying = useCallback(
    (projectId: string) => {
      if (playingIdRef.current === projectId) stop();
    },
    [stop]
  );

  return {
    playingId,
    activeId,
    isPlaying,
    trackMeta,
    loadingId,
    currentTime,
    duration,
    toggle,
    toggleMaster,
    pause,
    resume,
    togglePause,
    seek,
    skip,
    stop,
    stopIfPlaying,
    ensureUrl,
    ensureMasterUrl,
  };
}

type BeatPreviewTransportProps = {
  active: boolean;
  currentTime: number;
  duration: number;
  onSeek: (sec: number) => void;
  onSkip: (delta: number) => void;
  disabled?: boolean;
};

/** Scrubber + time + ±10s (Suno-style). */
export function BeatPreviewTransport({
  active,
  currentTime,
  duration,
  onSeek,
  onSkip,
  disabled,
}: BeatPreviewTransportProps) {
  const { colors: C } = useTheme();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);

  if (!active) return null;

  const dur = duration > 0 ? duration : 0;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (currentTime / dur) * 100)) : 0;

  function seekFromClientX(clientX: number) {
    const el = trackRef.current;
    if (!el || dur <= 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    onSeek(ratio * dur);
  }

  const chip: React.CSSProperties = {
    padding: "4px 8px",
    borderRadius: 8,
    border: `1px solid ${C.border}`,
    background: C.surface,
    color: C.brass,
    fontSize: 11,
    fontWeight: 700,
    cursor: disabled ? "wait" : "pointer",
    fontFamily: "inherit",
    flexShrink: 0,
    opacity: disabled ? 0.5 : 1,
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        marginTop: 10,
        width: "100%",
        minWidth: 0,
      }}
    >
      <button type="button" aria-label="Back 10 seconds" disabled={disabled} onClick={() => onSkip(-10)} style={chip}>
        −10
      </button>
      <span
        style={{
          fontSize: 11,
          fontVariantNumeric: "tabular-nums",
          color: C.textMuted,
          minWidth: 36,
          textAlign: "right",
          fontFamily: "inherit",
        }}
      >
        {formatAudioTime(currentTime)}
      </span>
      <div
        ref={trackRef}
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(dur)}
        aria-valuenow={Math.round(currentTime)}
        tabIndex={0}
        onPointerDown={(e) => {
          if (disabled) return;
          dragging.current = true;
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          seekFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!dragging.current || disabled) return;
          seekFromClientX(e.clientX);
        }}
        onPointerUp={() => {
          dragging.current = false;
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "ArrowLeft") onSkip(-5);
          if (e.key === "ArrowRight") onSkip(5);
        }}
        style={{
          flex: 1,
          height: 28,
          display: "flex",
          alignItems: "center",
          cursor: disabled ? "default" : "pointer",
          minWidth: 48,
          touchAction: "none",
        }}
      >
        <div
          style={{
            position: "relative",
            width: "100%",
            height: 6,
            borderRadius: 999,
            background: C.border,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              bottom: 0,
              width: `${pct}%`,
              background: `linear-gradient(90deg, ${C.brass}, #FFB089)`,
              borderRadius: 999,
            }}
          />
        </div>
      </div>
      <span
        style={{
          fontSize: 11,
          fontVariantNumeric: "tabular-nums",
          color: C.textMuted,
          minWidth: 36,
          fontFamily: "inherit",
        }}
      >
        {formatAudioTime(dur)}
      </span>
      <button type="button" aria-label="Forward 10 seconds" disabled={disabled} onClick={() => onSkip(10)} style={chip}>
        +10
      </button>
    </div>
  );
}

export function BeatPlayButton({
  isPlaying,
  loading,
  disabled,
  onClick,
}: {
  isPlaying: boolean;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { colors: C } = useTheme();
  return (
    <button
      type="button"
      aria-label={isPlaying ? "Pause beat" : "Play beat"}
      disabled={disabled || loading}
      onClick={onClick}
      style={{
        width: 44,
        height: 44,
        borderRadius: 999,
        border: "none",
        flexShrink: 0,
        cursor: disabled || loading ? "wait" : "pointer",
        background: isPlaying ? `linear-gradient(180deg, #FFB089, ${C.brass})` : C.bgDeep || C.surface,
        color: isPlaying ? "#1A1208" : C.brass,
        display: "grid",
        placeItems: "center",
        fontSize: 14,
        fontWeight: 700,
        fontFamily: "inherit",
        opacity: disabled || loading ? 0.6 : 1,
      }}
    >
      {loading ? (
        <span style={{ fontSize: 12, fontWeight: 700 }}>…</span>
      ) : isPlaying ? (
        <IconPause size={18} color="currentColor" />
      ) : (
        <IconPlay size={18} color="currentColor" />
      )}
    </button>
  );
}

export type BeatActionsSheetIcon =
  | "booth"
  | "console"
  | "download"
  | "delete"
  | "link"
  | "edit"
  | "play"
  | "share"
  | "image"
  | "more";

export type BeatActionsSheetItem = {
  key: string;
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Visual icon key — falls back to key if omitted. */
  icon?: BeatActionsSheetIcon | string;
};

/** Suno-style ⋮ → bottom/side sheet of actions (no crowded card chips). */

function SheetIcon({ name }: { name: string }) {
  const n = name.toLowerCase();
  const common = {
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (n === "booth" || n === "mic") {
    return (
      <svg {...common}>
        <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
        <path d="M19 11a7 7 0 0 1-14 0" />
        <path d="M12 18v3" />
      </svg>
    );
  }
  if (n === "console" || n === "edit") {
    return (
      <svg {...common}>
        <rect x="3" y="4" width="18" height="14" rx="2" />
        <path d="M7 15h4M7 8h10M7 11h10" />
      </svg>
    );
  }
  if (n === "download") {
    return (
      <svg {...common}>
        <path d="M12 3v12" />
        <path d="M8 11l4 4 4-4" />
        <path d="M5 21h14" />
      </svg>
    );
  }
  if (n === "delete") {
    return (
      <svg {...common}>
        <path d="M3 6h18" />
        <path d="M8 6V4h8v2" />
        <path d="M19 6l-1 14H6L5 6" />
      </svg>
    );
  }
  if (n === "link" || n === "share") {
    return (
      <svg {...common}>
        <circle cx="18" cy="5" r="3" />
        <circle cx="6" cy="12" r="3" />
        <circle cx="18" cy="19" r="3" />
        <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
      </svg>
    );
  }
  if (n === "image" || n === "cover") {
    return (
      <svg {...common}>
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <circle cx="9" cy="9" r="1.8" />
        <path d="M21 15l-5-5L5 21" />
      </svg>
    );
  }
  if (n === "play") {
    return (
      <svg {...common}>
        <path d="M8 5v14l11-7z" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="18" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function BeatActionsSheet({
  open,
  title,
  subtitle,
  items,
  onClose,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  items: BeatActionsSheetItem[];
  onClose: () => void;
}) {
  const { colors: C } = useTheme();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const regular = items.filter((it) => !it.danger);
  const danger = items.filter((it) => it.danger);
  const initials = (title || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "AP";

  const renderItem = (it: BeatActionsSheetItem, i: number, list: BeatActionsSheetItem[]) => {
    const iconKey = String(it.icon || it.key);
    return (
      <button
        key={it.key}
        type="button"
        className="ap-sheet-item"
        disabled={it.disabled}
        onClick={() => {
          if (it.disabled) return;
          it.onClick();
          onClose();
        }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          width: "100%",
          textAlign: "left",
          padding: "12px 14px",
          border: "none",
          borderBottom: i < list.length - 1 ? "1px solid rgba(255,255,255,0.06)" : "none",
          background: "transparent",
          color: it.danger ? "#FF6B6B" : "#F5F6FA",
          fontSize: 15,
          fontWeight: 550,
          fontFamily: "inherit",
          cursor: it.disabled ? "wait" : "pointer",
          opacity: it.disabled ? 0.5 : 1,
        }}
      >
        <span
          aria-hidden
          style={{
            width: 36,
            height: 36,
            borderRadius: 12,
            display: "grid",
            placeItems: "center",
            flexShrink: 0,
            background: it.danger ? "rgba(255,107,107,0.12)" : "rgba(255,255,255,0.07)",
            color: it.danger ? "#FF6B6B" : "#F5F6FA",
          }}
        >
          <SheetIcon name={iconKey} />
        </span>
        <span style={{ flex: 1 }}>{it.label}</span>
        {!it.danger && (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5C606C" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <path d="M9 6l6 6-6 6" />
          </svg>
        )}
      </button>
    );
  };

  const group = (list: BeatActionsSheetItem[]) =>
    list.length ? (
      <div style={{ borderRadius: 20, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.06)", overflow: "hidden" }}>
        {list.map((it, i) => renderItem(it, i, list))}
      </div>
    ) : null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 200,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        fontFamily: '"Inter", system-ui, -apple-system, sans-serif',
      }}
    >
      <style>{`
        @keyframes apSheetUp { from { transform: translateY(100%); } to { transform: translateY(0); } }
        @keyframes apSheetFade { from { opacity: 0; } to { opacity: 1; } }
        .ap-sheet-item:active { background: rgba(255,255,255,0.06) !important; }
        @media (hover: hover) { .ap-sheet-item:hover { background: rgba(255,255,255,0.05) !important; } }
      `}</style>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        style={{
          position: "absolute",
          inset: 0,
          border: "none",
          background: "rgba(0,0,0,0.6)",
          backdropFilter: "blur(6px)",
          WebkitBackdropFilter: "blur(6px)",
          cursor: "pointer",
          padding: 0,
          animation: "apSheetFade 200ms ease",
        }}
      />
      <div
        style={{
          position: "relative",
          width: "100%",
          maxWidth: 440,
          borderRadius: "28px 28px 0 0",
          background: "#121319",
          border: "1px solid rgba(255,255,255,0.08)",
          borderBottom: "none",
          boxShadow: "0 -20px 50px rgba(0,0,0,0.55)",
          padding: "10px 16px calc(20px + env(safe-area-inset-bottom, 0px))",
          boxSizing: "border-box",
          maxHeight: "min(88vh, 680px)",
          overflowY: "auto",
          animation: "apSheetUp 260ms cubic-bezier(0.2, 0.8, 0.2, 1)",
          color: "#F5F6FA",
        }}
      >
        <div style={{ width: 40, height: 5, borderRadius: 999, background: "rgba(255,255,255,0.18)", margin: "0 auto 16px" }} />
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 18 }}>
          <span
            aria-hidden
            style={{
              width: 52,
              height: 52,
              borderRadius: 16,
              flexShrink: 0,
              display: "grid",
              placeItems: "center",
              background: "linear-gradient(150deg, #2C5BD8 0%, #A02E8A 100%)",
              color: "rgba(255,255,255,0.85)",
              fontWeight: 800,
              fontSize: 17,
            }}
          >
            {initials}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 17, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</div>
            {subtitle ? (
              <div style={{ fontSize: 13, color: "#8E92A0", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {subtitle}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            style={{
              width: 34,
              height: 34,
              flexShrink: 0,
              borderRadius: 999,
              border: "none",
              background: "rgba(255,255,255,0.08)",
              color: "#F5F6FA",
              cursor: "pointer",
              display: "grid",
              placeItems: "center",
              padding: 0,
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {group(regular)}
          {group(danger)}
        </div>
      </div>
    </div>,
    document.body
  );
}

export function BeatMoreButton({ onClick, active }: { onClick: () => void; active?: boolean }) {
  const { colors: C } = useTheme();
  return (
    <button
      type="button"
      aria-label="More actions"
      onClick={onClick}
      style={{
        width: 40,
        height: 40,
        borderRadius: 12,
        border: `1px solid ${active ? C.brassLine || C.brass : C.border}`,
        background: active ? C.brassSoft || "transparent" : "transparent",
        color: active ? C.brass : C.textMuted,
        display: "grid",
        placeItems: "center",
        cursor: "pointer",
        padding: 0,
        flexShrink: 0,
        fontSize: 18,
        fontWeight: 800,
        letterSpacing: 1,
        fontFamily: "inherit",
        lineHeight: 1,
      }}
    >
      ⋮
    </button>
  );
}


/** Deterministic two-tone gradient per track (matches library cover art). */
const MINI_GRADS: [string, string][] = [
  ["#CD8921", "#7A3E12"],
  ["#E2A33B", "#5B2A86"],
  ["#F0B35A", "#1F6F78"],
  ["#D9822B", "#8E2C48"],
  ["#C9A227", "#2F4B9A"],
  ["#E39B4B", "#3B7A3E"],
];
function miniGrad(seed: string): [string, string] {
  let n = 0;
  const s = seed || "song";
  for (let i = 0; i < s.length; i++) n = (n + s.charCodeAt(i) * (i + 1)) % MINI_GRADS.length;
  return MINI_GRADS[n];
}

const MINI_CSS = `
.ap-mini{position:fixed;z-index:60;left:12px;right:12px;
  bottom:calc(118px + env(safe-area-inset-bottom,0px));
  border-radius:22px;overflow:hidden;color:#fff;
  background:rgba(14,13,18,0.88);
  backdrop-filter:blur(24px) saturate(170%);-webkit-backdrop-filter:blur(24px) saturate(170%);
  border:1px solid rgba(255,255,255,0.10);
  box-shadow:inset 0 1px 0 rgba(255,255,255,0.10),0 18px 44px -14px rgba(0,0,0,0.75);
  animation:apMiniIn 260ms cubic-bezier(.2,.9,.3,1.2)}
@keyframes apMiniIn{from{transform:translateY(16px) scale(.97);opacity:0}to{transform:none;opacity:1}}
.ap-mini-tint{position:absolute;inset:0;opacity:.32;pointer-events:none}
.ap-mini-row{position:relative;display:flex;align-items:center;gap:10px;padding:10px 10px 12px 10px}
.ap-mini-main{display:flex;align-items:center;gap:11px;flex:1;min-width:0;border:none;background:transparent;padding:0;color:inherit;font-family:inherit;text-align:left;cursor:pointer}
.ap-mini-cover{position:relative;width:46px;height:46px;border-radius:13px;flex-shrink:0;display:grid;place-items:center;
  box-shadow:0 6px 16px -6px rgba(0,0,0,.6),inset 0 0 0 1px rgba(255,255,255,.14)}
.ap-mini-cover[data-playing="true"]::after{content:"";position:absolute;inset:-3px;border-radius:15px;border:2px solid rgba(240,179,90,.75);animation:apMiniPulse 1.6s ease-in-out infinite}
@keyframes apMiniPulse{0%,100%{opacity:.25}50%{opacity:1}}
.ap-mini-title{font-weight:700;font-size:14.5px;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ap-mini-sub{display:flex;align-items:center;gap:7px;font-size:12px;color:rgba(255,255,255,.62);margin-top:3px;white-space:nowrap;overflow:hidden}
.ap-mini-sub span{overflow:hidden;text-overflow:ellipsis}
.ap-mini-eq{display:inline-flex;align-items:flex-end;gap:2px;height:11px;flex-shrink:0}
.ap-mini-eq i{display:block;width:2.5px;border-radius:2px;background:#F0B35A;height:30%}
.ap-mini-eq[data-on="true"] i{animation:apMiniEq .9s ease-in-out infinite}
.ap-mini-eq[data-on="true"] i:nth-child(2){animation-delay:-.3s}
.ap-mini-eq[data-on="true"] i:nth-child(3){animation-delay:-.6s}
@keyframes apMiniEq{0%,100%{height:25%}50%{height:100%}}
.ap-mini-btn{width:38px;height:38px;border-radius:999px;border:none;background:transparent;color:rgba(255,255,255,.82);display:grid;place-items:center;cursor:pointer;flex-shrink:0;padding:0;font-family:inherit;transition:background 160ms,transform 120ms}
.ap-mini-btn:hover{background:rgba(255,255,255,.08)}
.ap-mini-btn:active{transform:scale(.92)}
.ap-mini-play{width:46px;height:46px;border-radius:999px;border:none;flex-shrink:0;display:grid;place-items:center;cursor:pointer;padding:0;
  background:#fff;color:#141018;box-shadow:0 8px 20px -8px rgba(255,255,255,.45);transition:transform 120ms,background 200ms}
.ap-mini-play[data-playing="true"]{background:linear-gradient(180deg,#F5C06A,#CD8921);color:#1A1208;box-shadow:0 8px 22px -8px rgba(205,137,33,.8)}
.ap-mini-play:active{transform:scale(.92)}
.ap-mini-play:disabled{cursor:wait;opacity:.85}
.ap-mini-spin{width:18px;height:18px;border-radius:999px;border:2.5px solid currentColor;border-right-color:transparent;animation:apMiniSpin .8s linear infinite}
@keyframes apMiniSpin{to{transform:rotate(360deg)}}
.ap-mini-close{position:absolute;top:6px;right:6px;width:22px;height:22px;font-size:14px;line-height:1;color:rgba(255,255,255,.45)}
.ap-mini-seek{position:absolute;left:0;right:0;bottom:0;height:14px;cursor:pointer;touch-action:none}
.ap-mini-track{position:absolute;left:14px;right:14px;bottom:5px;height:3px;border-radius:3px;background:rgba(255,255,255,.12)}
.ap-mini-fill{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:linear-gradient(90deg,#CD8921,#F5C06A)}
.ap-mini-knob{position:absolute;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:999px;background:#fff;box-shadow:0 0 0 3px rgba(205,137,33,.35);opacity:0;transition:opacity 160ms}
.ap-mini:hover .ap-mini-knob,.ap-mini-seek[data-drag="true"] .ap-mini-knob{opacity:1}
.ap-mini-time{display:none}
@media (max-width:370px){.ap-mini-skip{display:none}}
@media (min-width:900px){
  .ap-mini{left:calc(50% + 124px);right:auto;bottom:22px;width:min(760px,calc(100vw - 320px));transform:translateX(-50%);animation:none}
  .ap-mini-row{padding:12px 16px 16px 12px;gap:14px}
  .ap-mini-cover{width:52px;height:52px}
  .ap-mini-time{display:block;font-size:11.5px;color:rgba(255,255,255,.55);font-variant-numeric:tabular-nums;flex-shrink:0;min-width:84px;text-align:right}
  .ap-mini-close{position:static;width:32px;height:32px}
}
@media (prefers-reduced-motion:reduce){.ap-mini,.ap-mini *{animation:none!important}}
`;

/** Floating now-playing card (Library Songs / Beats). Sits above the mobile nav + its centre button. */
export function LibraryMiniPlayer({
  open,
  title,
  subtitle,
  seed,
  isPlaying,
  loading,
  currentTime,
  duration,
  onTogglePlay,
  onSeek,
  onSkip,
  onClose,
  onExpand,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  seed?: string;
  isPlaying: boolean;
  loading?: boolean;
  currentTime: number;
  duration: number;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onSkip: (delta: number) => void;
  onClose?: () => void;
  /** Tap cover/title → full-screen player (Suno / Mureka). */
  onExpand?: () => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  if (!open) return null;
  if (typeof document === "undefined") return null;
  const dur = duration > 0 ? duration : 0;
  const shown = drag != null ? drag : currentTime;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (shown / dur) * 100)) : 0;
  const [a, b] = miniGrad(seed || title || "now-playing");
  const timeText = `${formatAudioTime(shown)} / ${formatAudioTime(dur)}`;

  const secFromEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = e.currentTarget.firstElementChild as HTMLElement | null;
    const rect = (track || e.currentTarget).getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    return x * dur;
  };

  return createPortal(
    <div className="ap-mini" role="region" aria-label="Now playing">
      <style>{MINI_CSS}</style>
      <div className="ap-mini-tint" style={{ background: `linear-gradient(110deg, ${a} 0%, ${b} 55%, transparent 100%)` }} />
      <div className="ap-mini-row">
        <button type="button" className="ap-mini-main" onClick={() => onExpand?.()} aria-label="Open full player">
          <div className="ap-mini-cover" data-playing={isPlaying} style={{ background: `linear-gradient(145deg, ${a}, ${b})` }}>
            <ArtistAvatar
              seed={seed || title || "now-playing"}
              size={40}
              shape="rounded"
              animated={isPlaying}
              style={{ borderRadius: 10, boxShadow: "none" }}
            />
          </div>
          <div style={{ flex: 1, minWidth: 0, paddingRight: onClose ? 14 : 0 }}>
            <div className="ap-mini-title">{title || "Now playing"}</div>
            <div className="ap-mini-sub">
              <span className="ap-mini-eq" data-on={isPlaying} aria-hidden>
                <i /><i /><i />
              </span>
              <span>{subtitle || timeText}</span>
            </div>
          </div>
        </button>
        <span className="ap-mini-time" aria-hidden>{timeText}</span>
        <button type="button" className="ap-mini-btn ap-mini-skip" aria-label="Back 10 seconds" onClick={() => onSkip(-10)}>
          <IconSkipBack size={18} color="currentColor" />
        </button>
        <button
          type="button"
          className="ap-mini-play"
          data-playing={isPlaying}
          aria-label={isPlaying ? "Pause" : "Play"}
          aria-busy={loading || undefined}
          onClick={onTogglePlay}
        >
          {loading ? <span className="ap-mini-spin" /> : isPlaying ? <IconPause size={19} color="currentColor" /> : <IconPlay size={19} color="currentColor" />}
        </button>
        <button type="button" className="ap-mini-btn ap-mini-skip" aria-label="Forward 10 seconds" onClick={() => onSkip(10)}>
          <IconSkipFwd size={18} color="currentColor" />
        </button>
        {onClose && (
          <button type="button" className="ap-mini-btn ap-mini-close" aria-label="Close player" onClick={onClose}>
            ×
          </button>
        )}
      </div>
      <div
        className="ap-mini-seek"
        data-drag={drag != null}
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(dur)}
        aria-valuenow={Math.round(shown)}
        onPointerDown={(e) => {
          if (dur <= 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(secFromEvent(e));
        }}
        onPointerMove={(e) => {
          if (drag == null) return;
          setDrag(secFromEvent(e));
        }}
        onPointerUp={(e) => {
          if (drag == null) return;
          const sec = secFromEvent(e);
          setDrag(null);
          onSeek(sec);
        }}
        onPointerCancel={() => setDrag(null)}
      >
        <div className="ap-mini-track">
          <div className="ap-mini-fill" style={{ width: `${pct}%` }} />
          <div className="ap-mini-knob" style={{ left: `${pct}%` }} />
        </div>
      </div>
    </div>,
    document.body
  );
}



/** Full-screen now-playing (Suno / Mureka style). */
export function LibraryFullPlayer({
  open,
  title,
  subtitle,
  seed,
  isPlaying,
  loading,
  currentTime,
  duration,
  onTogglePlay,
  onSeek,
  onSkip,
  onClose,
  onDownload,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  seed?: string;
  isPlaying: boolean;
  loading?: boolean;
  currentTime: number;
  duration: number;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onSkip: (delta: number) => void;
  onClose: () => void;
  onDownload?: () => void;
}) {
  const { colors: C } = useTheme();
  if (!open) return null;
  if (typeof document === "undefined") return null;
  const dur = duration > 0 ? duration : 0;
  const pct = dur > 0 ? Math.min(100, (currentTime / dur) * 100) : 0;
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 220,
        background: C.bg || C.bgDeep || "#0c0c0c",
        display: "flex",
        flexDirection: "column",
        padding:
          "calc(12px + env(safe-area-inset-top, 0px)) 20px calc(20px + env(safe-area-inset-bottom, 0px))",
        color: C.text,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          style={{
            width: 40,
            height: 40,
            borderRadius: 999,
            border: `1px solid ${C.border}`,
            background: C.surface || "rgba(0,0,0,0.04)",
            color: C.text,
            fontSize: 22,
            fontWeight: 500,
            lineHeight: 1,
            cursor: "pointer",
            fontFamily: "inherit",
            display: "grid",
            placeItems: "center",
            padding: 0,
          }}
        >
          ×
        </button>
        <span
          style={{
            fontSize: 12,
            letterSpacing: 1.5,
            textTransform: "uppercase",
            color: C.textMuted,
            fontWeight: 600,
          }}
        >
          Now playing
        </span>
        <div style={{ width: 40 }} />
      </div>

      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 28,
          minHeight: 0,
          padding: "12px 0",
        }}
      >
        <div
          style={{
            width: "min(78vw, 320px)",
            aspectRatio: "1",
            borderRadius: 24,
            overflow: "hidden",
            boxShadow: "0 24px 60px rgba(0,0,0,0.45)",
            display: "grid",
            placeItems: "center",
            background: C.surface || "#111",
          }}
        >
          <ArtistAvatar
            seed={seed || title || "now-playing"}
            size={320}
            shape="rounded"
            animated={isPlaying}
            style={{
              width: "100%",
              height: "100%",
              borderRadius: 24,
              boxShadow: "none",
            }}
          />
        </div>

        <div style={{ width: "100%", maxWidth: 360, textAlign: "left" }}>
          <div
            style={{
              fontSize: 20,
              fontWeight: 700,
              lineHeight: 1.25,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {title || "Untitled"}
          </div>
          <div
            style={{
              fontSize: 14,
              color: C.textMuted,
              marginTop: 6,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {subtitle || "AP Studio"}
          </div>
        </div>

        {/* scrubber */}
        <div style={{ width: "100%", maxWidth: 360 }}>
          <div
            role="slider"
            aria-valuemin={0}
            aria-valuemax={Math.round(dur)}
            aria-valuenow={Math.round(currentTime)}
            tabIndex={0}
            onClick={(e) => {
              if (dur <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              onSeek(x * dur);
            }}
            style={{
              height: 28,
              display: "flex",
              alignItems: "center",
              cursor: "pointer",
              touchAction: "none",
            }}
          >
            <div
              style={{
                position: "relative",
                width: "100%",
                height: 4,
                borderRadius: 999,
                background: "rgba(255,255,255,0.12)",
              }}
            >
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: `${pct}%`,
                  borderRadius: 999,
                  background: C.text || "#fff",
                }}
              />
              <div
                style={{
                  position: "absolute",
                  left: `calc(${pct}% - 6px)`,
                  top: "50%",
                  transform: "translateY(-50%)",
                  width: 12,
                  height: 12,
                  borderRadius: 999,
                  background: C.text || "#fff",
                }}
              />
            </div>
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: 11,
              color: C.textMuted,
              fontVariantNumeric: "tabular-nums",
              marginTop: 2,
            }}
          >
            <span>{formatAudioTime(currentTime)}</span>
            <span>{formatAudioTime(dur)}</span>
          </div>
        </div>

        {/* transport */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 28,
            width: "100%",
            maxWidth: 360,
          }}
        >
          <button
            type="button"
            aria-label="Back 10 seconds"
            onClick={() => onSkip(-10)}
            style={fullCtrl(C)}
          >
            <IconSkipBack size={22} color="currentColor" />
          </button>
          <button
            type="button"
            aria-label={isPlaying ? "Pause" : "Play"}
            disabled={loading}
            onClick={onTogglePlay}
            style={{
              width: 72,
              height: 72,
              borderRadius: 999,
              border: "none",
              background: C.text || "#fff",
              color: C.bg || "#0c0c0c",
              fontSize: 22,
              fontWeight: 700,
              cursor: loading ? "wait" : "pointer",
              fontFamily: "inherit",
              display: "grid",
              placeItems: "center",
            }}
          >
            {loading ? (
            <span style={{ fontSize: 12 }}>…</span>
          ) : isPlaying ? (
            <IconPause size={18} color="currentColor" />
          ) : (
            <IconPlay size={18} color="currentColor" />
          )}
          </button>
          <button
            type="button"
            aria-label="Forward 10 seconds"
            onClick={() => onSkip(10)}
            style={fullCtrl(C)}
          >
            <IconSkipFwd size={22} color="currentColor" />
          </button>
        </div>

        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            style={{
              marginTop: 8,
              padding: "12px 28px",
              borderRadius: 999,
              border: `1px solid ${C.border}`,
              background: "transparent",
              color: C.text,
              fontWeight: 600,
              fontSize: 14,
              cursor: "pointer",
              fontFamily: "inherit",
            }}
          >
            Download
          </button>
        )}
      </div>
    </div>,
    document.body
  );
}

function fullCtrl(C: { border: string; textMuted: string }): React.CSSProperties {
  return {
    width: 48,
    height: 48,
    borderRadius: 999,
    border: "none",
    background: "transparent",
    color: C.textMuted,
    fontSize: 18,
    fontWeight: 700,
    cursor: "pointer",
    fontFamily: "inherit",
    display: "grid",
    placeItems: "center",
  };
}

function miniCtrl(C: { border: string; textMuted: string; surface?: string }): React.CSSProperties {
  return {
    width: 36,
    height: 36,
    borderRadius: 999,
    border: `1px solid ${C.border}`,
    background: "transparent",
    color: C.textMuted,
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
    flexShrink: 0,
    fontFamily: "inherit",
    display: "grid",
    placeItems: "center",
    padding: 0,
  };
}
