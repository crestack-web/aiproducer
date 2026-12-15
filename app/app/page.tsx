"use client";
import { FullPageLoader, SkeletonCardGrid, SkeletonRows } from "@/components/loading-states";
import { AppUsageAnalytics } from "@/components/product-analytics";

import React, { useEffect, useState, Suspense } from "react";
import { createPortal } from "react-dom";
import "./suno-ui.css";
import {
  useBeatAudio,
  BeatPreviewTransport,
  BeatPlayButton,
  BeatMoreButton,
  BeatActionsSheet,
  LibraryMiniPlayer,
  LibraryFullPlayer,
  IconPlay,
  IconPause,
  formatAudioTime,
} from "@/components/beat-preview-player";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { useTheme } from "@/lib/theme";
import { IconBell, NotificationsPanel, type NotifItem } from "@/components/invite-notifications";
import { grantedPlanForEmail, planDisplayName, resolveSubscriptionPlan } from "@/lib/subscription-grants";
import { CoverArt } from "@/components/studio-player";
import { forceDownloadFromApi } from "@/lib/download-audio";
import { ApPaywall } from "@/components/ap-paywall";
import { ArtistAvatar, IconSettingsCog, stableAvatarSeed } from "@/components/artist-avatar";
import { FeatureBanner } from "@/components/feature-banner";
import { SONG_PATH_CREDITS } from "@/lib/credits/catalog";
import { trackTikTokEvent } from "@/components/tiktok-pixel";

type MasterVersion = {
  job_id: string;
  version: number;
  audio_path: string;
  completed_at: string | null;
  engine_version: string | null;
  /** "V<n>" from /api/projects (produce order per project) */
  version_label?: string;
  /** "<project title> V<n>" */
  title?: string;
};

type Project = {
  id: string;
  title: string;
  status: string;
  genre: string | null;
  mood: string | null;
  updated_at: string;
  has_master?: boolean;
  has_beat?: boolean;
  beat_source?: string | null;
  masters?: MasterVersion[];
  master_count?: number;
  /** Square cover — from metadata.cover_url or generated gradient seed */
  cover_url?: string | null;
  metadata?: Record<string, unknown> | null;
};
type Tab = "home" | "library" | "profile";

/** Short-lived client cache so bottom-nav remounts (Studio ↔ Home) feel instant. */
const APP_CACHE_TTL_MS = 90_000;
type AppListCache = {
  at: number;
  projects: Project[];
  userName: string;
  userEmail: string | null;
  userId: string | null;
  userGenre: string | null;
  userPlan: string;
  isAdmin?: boolean;
};
let appListCache: AppListCache | null = null;

function AppInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { colors: C } = useTheme();
  const [userName, setUserName] = useState("");
  const [profileReady, setProfileReady] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [userGenre, setUserGenre] = useState<string | null>(null);
  const [userPlan, setUserPlan] = useState<string | null>(null);
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editGenre, setEditGenre] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileSubView, setProfileSubView] = useState<"main" | "settings">("main");
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/metrics");
        if (!cancelled) setIsAdmin(res.ok);
      } catch {
        if (!cancelled) setIsAdmin(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>(() => {
    const initialTab = searchParams.get("tab");
    return initialTab === "library" || initialTab === "profile" ? initialTab : "home";
  });
  const [libraryTab, setLibraryTab] = useState<"songs" | "beats" | "recordings">("songs");
  const [librarySearchOpen, setLibrarySearchOpen] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [downloadModal, setDownloadModal] = useState<{ id: string; title: string; jobId?: string; version?: number } | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [fullPlayerOpen, setFullPlayerOpen] = useState(false);
  const [paywallProject, setPaywallProject] = useState<{ id: string; title: string; jobId?: string; version?: number } | null>(null);
  const [beatPlayError, setBeatPlayError] = useState<string | null>(null);
  const [beatPay, setBeatPay] = useState<{
    projectId: string;
    title: string;
    amountUsd: number;
    currency?: string;
    chargeMajor?: number;
  } | null>(null);
  const [beatPayBusy, setBeatPayBusy] = useState(false);
  const [beatMenu, setBeatMenu] = useState<{ id: string; title: string; meta: string } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{
    id: string;
    title: string;
    meta: string;
    isReady: boolean;
    jobId?: string;
    version?: number;
  } | null>(null);
  const beatAudio = useBeatAudio({
    onError: (message) => setBeatPlayError(message),
  });
  const {
    playingId,
    activeId,
    isPlaying: audioIsPlaying,
    trackMeta,
    loadingId: loadingPlayId,
    currentTime,
    duration,
    toggle: togglePlayBeat,
    toggleMaster: togglePlayMaster,
    pause: pauseAudio,
    resume: resumeAudio,
    togglePause: togglePauseAudio,
    seek,
    skip,
    stop,
    stopIfPlaying,
    ensureUrl: ensureBeatUrl,
  } = beatAudio;

  useEffect(() => {
    const t = searchParams.get("tab");
    setTab(t === "library" || t === "profile" ? t : "home");
    if (t === "profile" && searchParams.get("view") === "settings") setProfileSubView("settings");
    if (t !== "profile") setProfileSubView("main");
    if (t === "create" || t === "studio") router.replace("/app/studio");
    if (searchParams.get("tour") === "1") {
      window.dispatchEvent(new Event("studio-tour-start"));
      router.replace(t ? `/app?tab=${t}` : "/app");
    }
  }, [searchParams, router]); // eslint-disable-line react-hooks/exhaustive-deps

  // Instant tab switches from bottom nav (no wait for router)
  useEffect(() => {
    function onShellTab(e: Event) {
      const tabKey = (e as CustomEvent<{ tab?: string }>).detail?.tab;
      if (tabKey === "library" || tabKey === "profile" || tabKey === "home") {
        setTab(tabKey);
        if (tabKey !== "profile") setProfileSubView("main");
      }
    }
    window.addEventListener("ap-shell-tab", onShellTab);
    return () => window.removeEventListener("ap-shell-tab", onShellTab);
  }, []);

  function selectTab(next: Tab) {
    setTab(next);
    if (next !== "profile") setProfileSubView("main");
    const url = next === "home" ? "/app" : `/app?tab=${next}`;
    if (`${window.location.pathname}${window.location.search}` !== url) {
      router.replace(url, { scroll: false });
    }
  }

  useEffect(() => {
    if (tab !== "library") {
      setFullPlayerOpen(false);
      stop();
      setBeatMenu(null);
      setProjectMenu(null);
    }
  }, [tab, stop]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (cancelled) return;
        if (!user) {
          router.replace("/auth?mode=login");
          return;
        }

        // Only reuse fresh data belonging to this signed-in artist. This avoids both
        // another account's projects flashing and an expired list replacing live data.
        if (!appListCache && typeof window !== "undefined") {
          try {
            const raw = sessionStorage.getItem("ap_app_cache");
            if (raw) appListCache = JSON.parse(raw) as AppListCache;
          } catch {}
        }
        const cached =
          appListCache?.userId === user.id && Date.now() - appListCache.at < APP_CACHE_TTL_MS
            ? appListCache
            : null;
        if (cached) {
          setUserName(cached.userName);
          setUserEmail(cached.userEmail);
          setUserId(cached.userId);
          setUserGenre(cached.userGenre);
          setUserPlan(cached.userPlan);
          setEditName(cached.userName);
          setEditGenre(cached.userGenre || "");
          setProjects(cached.projects);
          setProfileReady(true);
          setLoading(false);
        }

        const { data: profile } = await supabase
          .from("profiles")
          .select("display_name, genre, metadata")
          .eq("id", user.id)
          .maybeSingle();
        if (cancelled) return;
        const name =
          (profile as { display_name?: string } | null)?.display_name ||
          user.email?.split("@")[0] ||
          "Artist";
        setUserName(name);
        setUserEmail(user.email || null);
        setUserId(user.id);
        const genre = ((profile as { genre?: string | null } | null)?.genre as string) || null;
        setUserGenre(genre);
        const meta = ((profile as { metadata?: Record<string, unknown> } | null)?.metadata ||
          {}) as Record<string, unknown>;
        const resolved = resolveSubscriptionPlan({
          email: user.email,
          metadata: meta,
        });
        const planLabel = planDisplayName(resolved);
        setUserPlan(planLabel);
        setEditName(name);
        setEditGenre(genre || "");
        setProfileReady(true);

        const res = await fetch("/api/projects", { cache: "no-store" });
        if (cancelled) return;
        if (res.ok) {
          const json = await res.json();
          const list: Project[] = (json.projects || [])
            .filter((p: Project) => p.status !== "draft")
            .map((p: Project) => {
              const meta =
                p.metadata && typeof p.metadata === "object"
                  ? (p.metadata as Record<string, unknown>)
                  : {};
              const cover =
                (typeof p.cover_url === "string" && p.cover_url) ||
                (typeof meta.cover_url === "string" && meta.cover_url) ||
                null;
              return { ...p, cover_url: cover, metadata: meta };
            });
          setProjects(list);
          appListCache = {
            at: Date.now(),
            projects: list,
            userName: name,
            userEmail: user.email || null,
            userId: user.id,
            userGenre: genre,
            userPlan: planLabel,
          };
          try {
            sessionStorage.setItem("ap_app_cache", JSON.stringify(appListCache));
          } catch {}
        }
        // A failed refresh deliberately leaves the last verified list untouched.
      } catch {
        // Auth/network failures must not replace visible real projects with empty/demo content.
      } finally {
        if (!cancelled) setLoading(false);
      }

      try {
        const wr = await fetch("/api/credits/wallet", { cache: "no-store" });
        if (wr.ok && !cancelled) {
          const wj = await wr.json();
          if (typeof wj?.wallet?.balance === "number") setCreditBalance(wj.wallet.balance);
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  function isFinishedSong(p: Project) {
    if (p.has_master) return true;
    const s = (p.status || "").toLowerCase();
    return s === "complete" || s === "completed" || s === "produced" || s === "done";
  }

  function projectCoverUrl(p: Project): string | null {
    if (p.cover_url) return p.cover_url;
    const meta = (p.metadata && typeof p.metadata === "object" ? p.metadata : {}) as Record<
      string,
      unknown
    >;
    const u = meta.cover_url;
    return typeof u === "string" && u.length > 8 ? u : null;
  }

  /** Compress image to ~512px JPEG data URL for metadata.cover_url (no extra storage route). */
  async function fileToCoverDataUrl(file: File): Promise<string> {
    const bitmap = await createImageBitmap(file);
    const max = 512;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    return canvas.toDataURL("image/jpeg", 0.82);
  }

  async function updateProjectCover(projectId: string, dataUrl: string) {
    const res = await fetch(`/api/projects/${projectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ metadata: { cover_url: dataUrl } }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(typeof j.error === "string" ? j.error : "Could not save cover");
    }
    setProjects((prev) =>
      prev.map((p) =>
        p.id === projectId
          ? {
              ...p,
              cover_url: dataUrl,
              metadata: { ...(p.metadata || {}), cover_url: dataUrl },
            }
          : p
      )
    );
    if (appListCache) {
      appListCache = {
        ...appListCache,
        at: Date.now(),
        projects: appListCache.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                cover_url: dataUrl,
                metadata: { ...(p.metadata || {}), cover_url: dataUrl },
              }
            : p
        ),
      };
    }
  }

  function matchesLibraryQuery(p: Project, extra = "") {
    const q = libraryQuery.trim().toLowerCase();
    if (!q) return true;
    const hay = [p.title, p.genre, p.mood, p.status, p.beat_source, extra]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }

  async function signOut() {
    await createClient().auth.signOut();
    router.replace("/");
  }

  async function saveProfile() {
    if (profileSaving) return;
    const name = editName.trim();
    if (!name) {
      setProfileMsg("Display name is required");
      return;
    }
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");
      const { error } = await supabase
        .from("profiles")
        .update({
          display_name: name,
          genre: editGenre.trim() || null,
        })
        .eq("id", user.id);
      if (error) throw new Error(error.message || "Could not save");
      setUserName(name);
      setUserGenre(editGenre.trim() || null);
      setEditProfileOpen(false);
      setProfileMsg("Profile updated");
      setTimeout(() => setProfileMsg(null), 2500);
    } catch (e) {
      setProfileMsg(e instanceof Error ? e.message : "Could not save profile");
    } finally {
      setProfileSaving(false);
    }
  }

  async function deleteProject(projectId: string, title: string) {
    if (deletingId) return;
    const ok = window.confirm(`Delete “${title || "this project"}”? This cannot be undone.`);
    if (!ok) return;
    setDeletingId(projectId);
    try {
      const res = await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "Could not delete");
      }
      stopIfPlaying(projectId);
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== projectId);
        if (appListCache) appListCache = { ...appListCache, at: Date.now(), projects: next };
        return next;
      });
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setDeletingId(null);
    }
  }

  async function downloadBeatFile(projectId: string, title: string) {
    try {
      const res = await fetch(`/api/projects/${projectId}/beat/download`, {
        credentials: "same-origin",
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        if (res.status === 402 || j.code === "PAYMENT_REQUIRED") {
          const cost = typeof j.beatCostUsd === "number" ? j.beatCostUsd : 0.5;
          setBeatPay({ projectId, title, amountUsd: cost, currency: j.currency, chargeMajor: j.chargeMajor });
          setBeatPlayError(null);
          return;
        }
        throw new Error(typeof j.error === "string" ? j.error : "Could not download beat");
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const match = /filename="([^"]+)"/i.exec(cd);
      const filename =
        match?.[1] ||
        `${(title || "beat").replace(/[^\w\-]+/g, "-").slice(0, 48)}.mp3`;
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      a.rel = "noopener";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
      setBeatPlayError(null);
    } catch (e) {
      setBeatPlayError(e instanceof Error ? e.message : "Download failed");
    }
  }


  async function startBeatCheckout() {
    if (!beatPay) return;
    setBeatPayBusy(true);
    const tiktokCheckout = {
      contents: [
        {
          content_id: "beat_license",
          content_type: "product",
          content_name: beatPay.title
            ? `Beat license — ${beatPay.title}`.slice(0, 120)
            : "Beat license",
        },
      ],
      value: beatPay.amountUsd,
      currency: "USD",
    };
    trackTikTokEvent("InitiateCheckout", tiktokCheckout);
    try {
      const res = await fetch(`/api/projects/${beatPay.projectId}/beat/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof j.error === "string" ? j.error : "Could not start payment");
      }
      if (j.unlocked) {
        setBeatPay(null);
        void downloadBeatFile(beatPay.projectId, beatPay.title);
        return;
      }
      if (typeof j.checkoutUrl === "string" && j.checkoutUrl) {
        trackTikTokEvent("AddPaymentInfo", tiktokCheckout);
        window.location.href = j.checkoutUrl;
        return;
      }
      throw new Error("No checkout URL returned");
    } catch (e) {
      setBeatPlayError(e instanceof Error ? e.message : "Payment failed to start");
    } finally {
      setBeatPayBusy(false);
    }
  }

  const initials = userName
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const rowStyle: React.CSSProperties = {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    padding: "12px 14px",
    borderRadius: 14,
    background: C.surface,
    border: `1px solid ${C.border}`,
    textDecoration: "none",
    color: C.text,
    minWidth: 0,
    overflow: "hidden",
  };
  const rowBody: React.CSSProperties = { flex: 1, minWidth: 0, overflow: "hidden" };
  const rowTitle: React.CSSProperties = {
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  };
  const rowMeta: React.CSSProperties = {
    fontSize: 12.5,
    color: C.textMuted,
    marginTop: 2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  };
  const rowAction: React.CSSProperties = { color: C.brass, fontSize: 13, fontWeight: 600, flexShrink: 0 };

  const eyebrow: React.CSSProperties = {
    fontFamily: "'IBM Plex Mono', monospace",
    fontSize: 12,
    letterSpacing: 2.5,
    color: C.brass,
    marginBottom: 12,
  };
  const h1: React.CSSProperties = {
    fontFamily: "Inter, system-ui, sans-serif",
    fontSize: "clamp(1.85rem, 4vw, 2.75rem)",
    lineHeight: 1.1,
    fontWeight: 700,
    letterSpacing: "-0.03em",
    margin: 0,
    color: C.text,
  };
  const sub: React.CSSProperties = {
    fontSize: 15.5,
    color: C.textMuted,
    marginTop: 14,
    lineHeight: 1.55,
    maxWidth: 440,
  };
  const primary: React.CSSProperties = {
    padding: "14px 20px",
    borderRadius: 14,
    border: "none",
    background: `linear-gradient(180deg, #D9962E, ${C.brass})`,
    color: "#0B0A0F",
    fontWeight: 650,
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.35), 0 10px 24px -10px rgba(193,122,18,0.7)",
    fontSize: 15,
    cursor: "pointer",
    fontFamily: "inherit",
  };
  const secondary: React.CSSProperties = {
    padding: "13px 18px",
    borderRadius: 14,
    border: `1px solid ${C.border}`,
    background: C.surface,
    color: C.text,
    fontWeight: 500,
    fontSize: 14.5,
    cursor: "pointer",
    fontFamily: "inherit",
  };
  const avatar: React.CSSProperties = {
    width: 36,
    height: 36,
    borderRadius: 999,
    background: `linear-gradient(145deg, ${C.brass}, #B8452A)`,
    color: "#1A1208",
    display: "grid",
    placeItems: "center",
    fontFamily: "Georgia, serif",
    fontSize: 13,
    fontWeight: 600,
    flexShrink: 0,
  };

  const ctaBtn: React.CSSProperties = {
    ...primary,
    display: "inline-block",
    textDecoration: "none",
  };


  function openDownloadPaywall(projectId: string, title: string, opts?: { jobId?: string; version?: number }) {
    setDownloadModal(null);
    setPaywallProject({ id: projectId, title, jobId: opts?.jobId, version: opts?.version });
    setPaywallOpen(true);
  }

  function handleDownloadResult(
    result: { ok: true } | { ok: false; error: string; code?: string },
    projectId: string,
    title: string,
    opts?: { jobId?: string; version?: number }
  ) {
    if (result.ok) {
      setDownloadModal(null);
      return;
    }
    if (result.code === "PAYWALL" || result.code === "PAYMENT_REQUIRED") {
      openDownloadPaywall(projectId, title, opts);
      return;
    }
    window.alert(result.error);
  }

  async function runDownload(
    projectId: string,
    title: string,
    format: "wav" | "mp3",
    opts?: { jobId?: string; version?: number }
  ) {
    setDownloadBusy(true);
    const result = await forceDownloadFromApi(
      projectId,
      format,
      `${title || "song"}.${format}`,
      opts
    );
    setDownloadBusy(false);
    handleDownloadResult(result, projectId, title, opts);
  }

  function IconBtn({
    label,
    onClick,
    children,
    danger,
  }: {
    label: string;
    onClick: () => void;
    children: React.ReactNode;
    danger?: boolean;
  }) {
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={onClick}
        style={{
          width: 36,
          height: 36,
          borderRadius: 10,
          border: `1px solid ${C.border}`,
          background: C.surface,
          color: danger ? "#E07070" : C.brass,
          display: "grid",
          placeItems: "center",
          cursor: "pointer",
          padding: 0,
          flexShrink: 0,
        }}
      >
        {children}
      </button>
    );
  }

  function SongVersionRow({
    projectId,
    title,
    meta,
    jobId,
    version,
    isReady,
  }: {
    projectId: string;
    title: string;
    meta: string;
    jobId?: string;
    version: number;
    isReady: boolean;
  }) {
    const playId = `master:${projectId}:${jobId || `v${version}`}`;
    const isActive = activeId === playId;
    const isPlaying = isActive && audioIsPlaying;
    const busy = loadingPlayId === playId || deletingId === projectId;
    return (
      <div className="ap-track" data-active={isActive} style={{ ["--ap-accent" as string]: C.brass } as React.CSSProperties}>
        <button
          type="button"
          className="ap-art"
          data-playing={isPlaying}
          aria-label={isPlaying ? "Pause" : "Play"}
          disabled={!isReady || busy}
          onClick={() => {
            if (!isReady) return;
            void togglePlayMaster(playId, projectId, {
              ...(jobId ? { jobId } : { version }),
              title,
              subtitle: meta,
              seed: title || projectId,
            });
          }}
          style={{ cursor: !isReady || busy ? "default" : "pointer" }}
        >
          <CoverArt seed={title || projectId} size={60} />
          <span
            style={{
              position: "absolute",
              inset: 0,
              display: "grid",
              placeItems: "center",
              background: isPlaying
                ? "rgba(0,0,0,0.35)"
                : "rgba(0,0,0,0.25)",
              color: "#fff",
              fontSize: 14,
              fontWeight: 700,
            }}
          >
            {loadingPlayId === playId ? (
              "…"
            ) : isPlaying ? (
              <IconPause size={18} color="#fff" />
            ) : (
              <IconPlay size={18} color="#fff" />
            )}
          </span>
        </button>
        <Link
          href={`/app/studio/${projectId}`}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            flex: 1,
            minWidth: 0,
            textDecoration: "none",
            color: "inherit",
          }}
        >
          <div style={rowBody}>
            <div className="ap-track-title" style={{ ...rowTitle, color: isActive ? C.brass : C.text }}>{title}</div>
            <div style={rowMeta}>
              {meta}
              {isPlaying ? " · Playing" : isActive ? " · Paused" : ""}
            </div>
          </div>
        </Link>
        {isReady && (
          <IconBtn
            label="Download this version"
            onClick={() => {
              const opts = jobId ? { jobId } : { version };
              void forceDownloadFromApi(
                projectId,
                "wav",
                `${title.replace(/[^a-zA-Z0-9._-]+/g, "_")}.wav`,
                opts
              ).then((r) => handleDownloadResult(r, projectId, title, opts));
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 3v12" />
              <path d="M8 11l4 4 4-4" />
              <path d="M5 21h14" />
            </svg>
          </IconBtn>
        )}
        <BeatMoreButton
          active={projectMenu?.id === projectId && projectMenu?.meta === meta}
          onClick={() =>
            setProjectMenu({
              id: projectId,
              title,
              meta,
              isReady,
              jobId,
              version,
            })
          }
        />
      </div>
    );
  }

  function ProjectCoverFallback({ seed }: { seed: string }) {
    // Deterministic gradient from title/id (same idea as CoverArt)
    let s = 0;
    for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
    const grads = [
      ["#3A2E52", "#0B0A0F"],
      ["#2E4A4A", "#0B0A0F"],
      ["#4A2E3A", "#0B0A0F"],
      ["#39422E", "#0B0A0F"],
      ["#2E3A4A", "#0B0A0F"],
      ["#4A3A2E", "#0B0A0F"],
    ];
    const [a, b] = grads[s % grads.length];
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: `linear-gradient(145deg, ${a}, ${b})`,
          display: "grid",
          placeItems: "center",
        }}
      >
        <span style={{ fontSize: 36, opacity: 0.85 }} aria-hidden>
          ♪
        </span>
      </div>
    );
  }

  function ProjectRow({ p, meta }: { p: Project; meta: string }) {
    const isReady = isFinishedSong(p);
    const cover = projectCoverUrl(p);
    const relative =
      p.updated_at
        ? (() => {
            try {
              const d = new Date(p.updated_at);
              const sec = Math.max(0, (Date.now() - d.getTime()) / 1000);
              if (sec < 60) return "just now";
              if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
              if (sec < 86400) return `${Math.floor(sec / 3600)} hours ago`;
              if (sec < 86400 * 7) return `${Math.floor(sec / 86400)} days ago`;
              return d.toLocaleDateString();
            } catch {
              return meta;
            }
          })()
        : meta;

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
        <div style={{ position: "relative", width: "100%", aspectRatio: "1 / 1" }}>
          <Link
            href={`/app/studio/${p.id}`}
            style={{
              display: "block",
              width: "100%",
              height: "100%",
              borderRadius: 16,
              overflow: "hidden",
              textDecoration: "none",
              color: "inherit",
              border: `1px solid ${C.border}`,
              background: C.surface,
              boxShadow: C.cardShadow || "0 6px 18px rgba(0,0,0,0.18)",
            }}
          >
            {cover ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={cover}
                alt=""
                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
              />
            ) : (
              <ProjectCoverFallback seed={p.id + (p.title || "")} />
            )}
          </Link>
          <div
            style={{
              position: "absolute",
              top: 8,
              right: 8,
              zIndex: 2,
            }}
          >
            <BeatMoreButton
              active={projectMenu?.id === p.id}
              onClick={() =>
                setProjectMenu({
                  id: p.id,
                  title: p.title,
                  meta,
                  isReady,
                })
              }
            />
          </div>
        </div>
        <div style={{ padding: "0 2px", minWidth: 0 }}>
          <Link
            href={`/app/studio/${p.id}`}
            style={{
              display: "block",
              textDecoration: "none",
              color: C.text,
              fontWeight: 650,
              fontSize: 13,
              letterSpacing: -0.15,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {p.title}
          </Link>
          <div
            style={{
              marginTop: 2,
              fontSize: 12,
              color: C.textFaint,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {relative}
          </div>
        </div>
      </div>
    );
  }


  /** Home dashboard: stage label + progress for a project. */
  const [homeNotifOpen, setHomeNotifOpen] = useState(false);
  const [notifSeenAt, setNotifSeenAt] = useState(0);
  useEffect(() => {
    try { setNotifSeenAt(Number(window.localStorage.getItem("ap_notif_seen_at") || 0)); } catch {}
  }, []);
  function relTime(iso: string) {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (m < 1) return "now";
    if (m < 60) return `${m}m`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h`;
    return `${Math.round(h / 24)}d`;
  }
  const homeNotifs: NotifItem[] = (() => {
    const list: NotifItem[] = [];
    if (creditBalance != null && creditBalance < SONG_PATH_CREDITS) {
      list.push({ id: "low-credits", title: "Running low on credits", body: `You have ${creditBalance} left — top up to unlock your next song.`, time: "", unread: true, accent: "#FF7A2F", onClick: () => setSubscribeOpen(true) });
    }
    [...projects]
      .filter((p) => p.updated_at)
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
      .slice(0, 8)
      .forEach((p) => {
        const st = homeStage(p);
        const title = p.title || "Untitled song";
        const body = st.label === "Mastered" ? "Your master is ready to play and release." : st.label === "Recording" ? "Vocals in progress — jump back into the booth." : st.label === "Beat ready" ? "Your beat is ready. Time to record." : "Song started. Pick a beat to get going.";
        list.push({ id: `p-${p.id}`, title: `${title} · ${st.label}`, body, time: relTime(p.updated_at), unread: new Date(p.updated_at).getTime() > notifSeenAt, onClick: () => router.push(`/app/studio/${p.id}`) });
      });
    return list;
  })();
  const homeUnread = homeNotifs.filter((n) => n.unread).length;
  function openHomeNotifs() {
    setHomeNotifOpen(true);
    const now = Date.now();
    try { window.localStorage.setItem("ap_notif_seen_at", String(now)); } catch {}
    setTimeout(() => setNotifSeenAt(now), 400);
  }

  function homeStage(p: Project): { label: string; progress: number } {
    if (isFinishedSong(p)) return { label: "Mastered", progress: 100 };
    const s = (p.status || "").toLowerCase();
    if (s.includes("record") || s === "in_progress") return { label: "Recording", progress: 65 };
    if (p.has_beat || s === "beat_ready") return { label: "Beat ready", progress: 45 };
    return { label: "Planning", progress: 20 };
  }

  const HOME_GRADS: [string, string, string][] = [
    ["#C17A12", "#0E8F6E", "#06342A"],
    ["#FF6F91", "#C2560F", "#2A1210"],
    ["#FF8A4C", "#7A6A10", "#1E1A08"],
    ["#8A93FF", "#A02E8A", "#1C1530"],
    ["#5EEAD4", "#2C5BD8", "#0C1430"],
    ["#FFC145", "#D6336C", "#2A0F1C"],
  ];

  function HomeCover({ p, small }: { p: Project; small?: boolean }) {
    const seed = p.id + (p.title || "");
    let s = 0;
    for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
    const [a, b, c] = HOME_GRADS[s % HOME_GRADS.length];
    const cover = projectCoverUrl(p);
    const initials = (p.title || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 2) || "AP";
    return (
      <span style={{ position: "absolute", inset: 0, display: "block", background: `radial-gradient(70% 60% at 25% 20%, ${a} 0%, transparent 70%), linear-gradient(150deg, ${b} 0%, ${b} 35%, ${c} 100%)` }}>
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
        )}
        <span aria-hidden style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(0,0,0,0) 45%, rgba(0,0,0,0.35) 100%)" }} />
        <span className="ap-home-card-initials" aria-hidden style={small ? { fontSize: 30, left: 8, bottom: 10 } : undefined}>
          {initials}
        </span>
      </span>
    );
  }

  /** One track card used everywhere (Home, Library, Profile) so tracks look the same across the app. */
  function TrackCard({
    p,
    title,
    subtitle,
    pill,
    isPlaying,
    busy,
    onPlay,
    onMore,
    playLabel,
  }: {
    p: Project;
    title: string;
    subtitle: string;
    pill: string;
    isPlaying: boolean;
    busy?: boolean;
    onPlay: () => void;
    onMore: () => void;
    playLabel?: string;
  }) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
        <div style={{ position: "relative" }}>
          <Link href={`/app/studio/${p.id}`} className="ap-home-card" aria-label={title}>
            <HomeCover p={p} />
          </Link>
          <span className="ap-home-pill">{pill}</span>
          <button
            type="button"
            className="ap-home-play ap-home-press"
            data-playing={isPlaying}
            aria-label={isPlaying ? "Pause" : playLabel || "Play"}
            disabled={busy}
            onClick={onPlay}
          >
            {isPlaying ? <IconPause size={18} color="currentColor" /> : <IconPlay size={18} color="currentColor" />}
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "0 2px", minWidth: 0 }}>
          <Link href={`/app/studio/${p.id}`} style={{ flex: 1, minWidth: 0, color: "inherit", textDecoration: "none" }}>
            <span className="ap-track-card-title">{title}</span>
            <span className="ap-track-card-meta">{isPlaying ? "Playing" : subtitle}</span>
          </Link>
          <button type="button" className="ap-home-more" aria-label="More options" onClick={onMore}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </button>
        </div>
      </div>
    );
  }

  function HomeProjectCard({ p, meta }: { p: Project; meta: string }) {
    const isReady = isFinishedSong(p);
    const latest = p.masters && p.masters.length > 0 ? p.masters[0] : null;
    const playId = `master:${p.id}:${latest?.job_id || "v1"}`;
    const isPlaying = activeId === playId && audioIsPlaying;
    const stage = homeStage(p);
    return (
      <TrackCard
        p={p}
        title={p.title}
        subtitle={p.genre || stage.label}
        pill={stage.label}
        isPlaying={isPlaying}
        busy={loadingPlayId === playId}
        playLabel={isReady ? "Play" : "Open project"}
        onPlay={() => {
          if (!isReady) {
            router.push(`/app/studio/${p.id}`);
            return;
          }
          void togglePlayMaster(playId, p.id, {
            ...(latest ? { jobId: latest.job_id } : { version: 1 }),
            title: p.title,
            subtitle: meta,
            seed: p.title || p.id,
          });
        }}
        onMore={() => setProjectMenu({ id: p.id, title: p.title, meta, isReady })}
      />
    );
  }

  function BeatTrackCard({ p }: { p: Project }) {
    const isPlaying = activeId === p.id && audioIsPlaying;
    const meta = [p.genre, p.mood].filter(Boolean).join(" · ") || p.status;
    return (
      <TrackCard
        p={p}
        title={p.title}
        subtitle={meta}
        pill={p.beat_source === "upload" ? "Upload" : "AP beat"}
        isPlaying={isPlaying}
        busy={loadingPlayId === p.id || deletingId === p.id}
        playLabel="Play beat"
        onPlay={() => {
          setBeatPlayError(null);
          void togglePlayBeat(p.id, { title: p.title, subtitle: meta || "Beat", seed: p.title || p.id });
        }}
        onMore={() => setBeatMenu({ id: p.id, title: p.title, meta: `Beat · ${meta}` })}
      />
    );
  }

  const activeNav = tab === "library" ? "library" : tab === "profile" ? "profile" : "home";

  return (
    <>
      <AppUsageAnalytics />
      <AppShell active={activeNav} userName={userName} userSeed={stableAvatarSeed({ userId, email: userEmail, name: userName })} onSignOut={signOut}>
<div
        className="dash-content"
        style={{ maxWidth: 1120, margin: "0 auto", padding: "28px 20px 40px", boxSizing: "border-box", width: "100%" }}
      >
        <style>{`
          .dash-content a[href^="/app/studio/"] > img,
          .dash-content a[href^="/app/studio/"] { transition: transform 240ms ease, box-shadow 240ms ease, border-color 240ms ease; }
          @media (hover: hover) {
            .dash-project-grid a[href^="/app/studio/"]:hover {
              transform: translateY(-3px);
              border-color: rgba(193,122,18,0.35) !important;
              box-shadow: 0 16px 36px -14px rgba(0,0,0,0.7), 0 0 0 1px rgba(193,122,18,0.15) !important;
            }
          }
          .dash-project-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 12px;
          }
          @media (min-width: 900px) {
            .dash-content { padding: 32px 8px 56px !important; }
            .dash-project-grid { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; gap: 16px !important; }
          }
          @media (min-width: 1200px) {
            .dash-content { max-width: 1200px !important; padding: 36px 12px 64px !important; }
            .dash-project-grid { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; gap: 18px !important; }
          }
        `}</style>

        <style>{`
              .ap-home, .ap-tracks { --hl-lime: #C17A12; --hl-lime-ink: #0B0A0F; --hl-orange: #C17A12; --hl-card: #13141B; --hl-card-hi: #1A1B24; --hl-line: rgba(255,255,255,0.08); --hl-text: #F5F6FA; --hl-muted: #8E92A0; --hl-display: "Archivo", "Inter", system-ui, sans-serif; color: var(--hl-text); }
              .ap-home-title { font-family: var(--hl-display); font-stretch: 125%; font-weight: 800; font-size: clamp(1.35rem, 5.6vw, 1.75rem); letter-spacing: -0.01em; line-height: 1.1; margin: 0; }
              .ap-home { padding-bottom: calc(112px + env(safe-area-inset-bottom, 0px)); }
              .ap-home-create-copy { min-width: 0; }
              .ap-home-create-action { flex-shrink: 0; }
              .ap-home-create-compact { display: flex; align-items: center; gap: 16px; padding: 18px !important; }
              .ap-home-create-compact .ap-home-create-copy { flex: 1; }
              .ap-home-create-compact .ap-home-create-badge, .ap-home-create-compact .ap-home-create-copy p { display: none !important; }
              .ap-home-create-compact h1 { margin-top: 0 !important; font-size: 20px; line-height: 1.25; letter-spacing: 0; }
              .ap-home-create-compact button { margin-top: 0 !important; padding: 12px 16px !important; white-space: nowrap; }
              @media (max-width: 359px) { .ap-home-create-compact { gap: 10px; padding: 14px !important; } .ap-home-create-compact h1 { font-size: 18px; } .ap-home-create-compact button { padding: 12px !important; font-size: 13px !important; } }
              @media (prefers-reduced-motion: reduce) { .ap-home-press, .ap-home-card { transition: none; } }
              .ap-home-press { transition: transform .15s ease; }
              .ap-home-press:active { transform: scale(0.96); }
              .ap-home-card { position: relative; display: block; width: 100%; aspect-ratio: 1 / 1; border-radius: 28px; overflow: hidden; text-decoration: none; color: inherit; isolation: isolate; box-shadow: 0 18px 40px -22px rgba(0,0,0,0.8); transition: transform 240ms ease; }
              @media (hover: hover) { .ap-home-card:hover { transform: translateY(-3px); } }
              .ap-home-card-initials { position: absolute; left: 7%; bottom: 7%; font-family: var(--hl-display); font-stretch: 125%; font-weight: 900; font-size: clamp(2.2rem, 11vw, 3.4rem); line-height: 1; letter-spacing: -0.02em; color: rgba(255,255,255,0.16); mix-blend-mode: overlay; pointer-events: none; text-transform: uppercase; }
              .ap-home-pill { position: absolute; top: 5%; left: 5%; padding: 5px 10px; border-radius: 999px; background: rgba(20,20,26,0.55); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); font-size: 11.5px; font-weight: 550; color: var(--hl-text); z-index: 2; }
              .ap-home-play { position: absolute; right: 6%; bottom: 6%; width: 22%; min-width: 40px; max-width: 48px; aspect-ratio: 1; border-radius: 999px; border: none; display: grid; place-items: center; background: #FFFFFF; color: #0B0A0F; cursor: pointer; z-index: 2; box-shadow: 0 8px 18px -6px rgba(0,0,0,0.55); padding: 0; }
              .ap-home-play:disabled { opacity: 0.55; cursor: default; }
              .ap-home-qa { min-width: 148px; flex-shrink: 0; text-align: left; padding: 18px 18px 20px; border-radius: 26px; border: 1px solid var(--hl-line); background: var(--hl-card); color: var(--hl-text); cursor: pointer; font-family: inherit; }
              .ap-home-qa-icon { width: 40px; height: 40px; border-radius: 999px; display: grid; place-items: center; background: rgba(255,255,255,0.06); color: var(--hl-lime); }
              .ap-home-progress { height: 6px; border-radius: 99px; background: rgba(255,255,255,0.07); overflow: hidden; margin-top: 10px; max-width: 220px; }
              .ap-home-progress > span { display: block; height: 100%; border-radius: 99px; background: var(--hl-lime); }
              .ap-home-more { appearance: none; border: none; background: none; color: var(--hl-muted); cursor: pointer; padding: 4px; line-height: 0; flex-shrink: 0; }
                          .ap-home-play[data-playing="true"] { background: var(--hl-lime); color: var(--hl-lime-ink); }
              .ap-tracks-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
              @media (min-width: 900px) { .ap-tracks-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
              .ap-track-card-title { display: block; font-size: 16px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--hl-text); }
              .ap-track-card-meta { display: block; margin-top: 2px; font-size: 13.5px; color: var(--hl-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            `}</style>
        {tab === "home" && (
          <>

            <div className="ap-home">
            {/* Greeting row — current artist avatar + credits */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 18 }}>
              <button
                type="button"
                onClick={() => selectTab("profile")}
                style={{ display: "flex", alignItems: "center", gap: 12, background: "none", border: "none", padding: 0, cursor: "pointer", color: "inherit", fontFamily: "inherit", minWidth: 0 }}
              >
                <ArtistAvatar seed={stableAvatarSeed({ userId, email: userEmail, name: userName })} size={46} />
                <span style={{ textAlign: "left", minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 13, color: "var(--hl-muted)" }}>
                    {(() => {
                      const h = new Date().getHours();
                      return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
                    })()}
                  </span>
                  <span style={{ display: "block", fontSize: 18, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {userName || "Artist"}
                  </span>
                </span>
              </button>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              {creditBalance != null && (
                <button type="button" onClick={() => setSubscribeOpen(true)} aria-label={`Buy credits; ${creditBalance.toLocaleString()} available`} style={{ flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 7, padding: "8px 12px 8px 14px", borderRadius: 999, border: "1px solid var(--hl-line)", background: "rgba(255,255,255,0.02)", color: "inherit", fontFamily: "inherit", fontSize: 13, fontWeight: 550, cursor: "pointer" }}>
                  <span aria-hidden style={{ width: 9, height: 9, borderRadius: 99, background: "var(--hl-lime)", boxShadow: "0 0 8px rgba(193,122,18,0.6)" }} />
                  {creditBalance.toLocaleString()} credits
                  <span aria-hidden style={{ marginLeft: 2, width: 18, height: 18, borderRadius: 99, background: "rgba(255,255,255,0.1)", display: "grid", placeItems: "center", fontSize: 14, lineHeight: 1 }}>+</span>
                </button>
              )}
              <button type="button" onClick={openHomeNotifs} aria-label={homeUnread ? `Notifications, ${homeUnread} new` : "Notifications"} style={{ position: "relative", width: 38, height: 38, borderRadius: 999, border: "1px solid var(--hl-line)", background: "rgba(255,255,255,0.02)", display: "grid", placeItems: "center", cursor: "pointer", color: "inherit" }}>
                <IconBell size={17} color={C.text} />
                {homeUnread > 0 && (
                  <span aria-hidden style={{ position: "absolute", top: -3, right: -3, minWidth: 17, height: 17, padding: "0 4px", borderRadius: 99, background: "var(--hl-lime)", color: "#0B0B0F", fontSize: 10, fontWeight: 800, display: "grid", placeItems: "center", boxShadow: "0 0 0 2px #0B0B0F" }}>{homeUnread > 9 ? "9+" : homeUnread}</span>
                )}
              </button>
              </div>
              <NotificationsPanel open={homeNotifOpen} onClose={() => setHomeNotifOpen(false)} onInvite={() => selectTab("profile")} colors={C} items={homeNotifs} />
            </div>

            {/* Continue latest */}
            {!loading && projects[0] && (
              <>
                <h2 className="ap-home-title" style={{ marginTop: 0, fontSize: 20 }}>Pick up where you left off</h2>
                <div style={{ marginTop: 12, marginBottom: 20, display: "flex", alignItems: "center", gap: 12, padding: 12, borderRadius: 20, border: "1px solid var(--hl-line)", background: "var(--hl-card)" }}>
                  <Link href={`/app/studio/${projects[0].id}`} style={{ display: "flex", alignItems: "center", gap: 16, flex: 1, minWidth: 0, color: "inherit", textDecoration: "none" }}>
                    <span style={{ position: "relative", width: 56, height: 56, borderRadius: 20, overflow: "hidden", flexShrink: 0, display: "block" }}>
                      <HomeCover p={projects[0]} small />
                    </span>
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span style={{ display: "block", fontSize: 17, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{projects[0].title}</span>
                      <span style={{ display: "block", marginTop: 2, fontSize: 13.5, color: "var(--hl-muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {[homeStage(projects[0]).label, projects[0].genre].filter(Boolean).join(" · ")}
                      </span>
                      <span className="ap-home-progress" aria-hidden>
                        <span style={{ width: `${homeStage(projects[0]).progress}%` }} />
                      </span>
                    </span>
                  </Link>
                  <Link
                    href={`/app/studio/${projects[0].id}`}
                    aria-label={`Resume ${projects[0].title}`}
                    className="ap-home-press"
                    style={{ width: 50, height: 50, borderRadius: 999, display: "grid", placeItems: "center", background: "var(--hl-orange)", color: "var(--hl-lime-ink)", flexShrink: 0, boxShadow: "0 10px 24px -10px rgba(193,122,18,0.7)" }}
                  >
                    <IconPlay size={20} color="currentColor" />
                  </Link>
                </div>
              </>
            )}

            {/* New artists see the full invitation; returning artists get a compact CTA. */}
            <div
              className={`ap-home-create${loading || projects.length > 0 ? " ap-home-create-compact" : ""}`}
              style={{
                position: "relative",
                overflow: "hidden",
                borderRadius: 30,
                padding: "26px 22px 24px",
                border: "1px solid var(--hl-line)",
                background:
                  "radial-gradient(110% 120% at 100% 100%, rgba(214,51,108,0.55), transparent 60%), radial-gradient(80% 90% at 0% 0%, rgba(193,122,18,0.10), transparent 60%), linear-gradient(135deg, #15161E 0%, #1A1520 55%, #3A1626 100%)",
              }}
            >
              <div className="ap-home-create-copy">
              <span className="ap-home-create-badge" style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 11px", borderRadius: 999, background: "rgba(193,122,18,0.12)", color: "var(--hl-lime)", fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                AI Producer
              </span>
              <h1 className="ap-home-title" style={{ marginTop: 14, maxWidth: 260 }}>
                What are we making today?
              </h1>
              <p style={{ margin: "8px 0 0", maxWidth: 240, fontSize: 14, color: "var(--hl-muted)" }}>
                Drop a beat, follow the plan and hit record.
              </p>
              </div>
              <div className="ap-home-create-action">
              <button
                type="button"
                className="ap-home-press"
                onClick={() => router.push("/app/studio")}
                style={{ marginTop: 20, display: "inline-flex", alignItems: "center", gap: 8, border: "none", borderRadius: 999, padding: "14px 26px", background: "var(--hl-lime)", color: "var(--hl-lime-ink)", fontFamily: "inherit", fontSize: 15, fontWeight: 700, cursor: "pointer", boxShadow: "0 10px 26px -10px rgba(193,122,18,0.6)" }}
              >
                <span aria-hidden style={{ fontSize: 18, lineHeight: 1 }}>+</span> Start a song
              </button>
              <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--hl-muted)" }}>Song unlock · {SONG_PATH_CREDITS} credits</p>
              </div>
            </div>

            <div style={{ marginTop: 36, display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12 }}>
              <h2 className="ap-home-title">Recent projects</h2>
              {projects.length > 0 && (
                <button type="button" onClick={() => selectTab("library")} style={{ background: "none", border: "none", padding: 0, color: "var(--hl-text)", fontFamily: "inherit", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
                  See all
                </button>
              )}
            </div>
            <div className="dash-project-grid ap-tracks-grid" style={{ marginTop: 16 }}>
              {loading && <SkeletonCardGrid count={4} />}
              {!loading && projects.length === 0 && (
                <div style={{ gridColumn: "1 / -1" }}>
                  <EmptyState
                    scene="home"
                    title="Nothing on the deck yet"
                    description="Your first song starts in Studio — drop a beat, follow the plan, and hit record."
                    action={
                      <button type="button" style={ctaBtn} onClick={() => router.push("/app/studio")}>
                        Open Studio
                      </button>
                    }
                  />
                </div>
              )}
              {projects.slice(0, 12).map((p) => (
                <HomeProjectCard key={p.id} p={p} meta={`${p.status} · ${[p.genre, p.mood].filter(Boolean).join(" · ")}`} />
              ))}
            </div>
            </div>
          </>
        )}

        {tab === "library" && (
          <>
            {!librarySearchOpen && (
              <FeatureBanner seed="ap-library-banner" variant="library" />
            )}
            {librarySearchOpen ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  marginTop: 12,
                  marginBottom: 16,
                }}
              >
                <div
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "12px 14px",
                    borderRadius: 999,
                    background: C.surface,
                    border: `1px solid ${C.border}`,
                  }}
                >
                  <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke={C.textMuted} strokeWidth="2" strokeLinecap="round" aria-hidden>
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-3.5-3.5" />
                  </svg>
                  <input
                    autoFocus
                    value={libraryQuery}
                    onChange={(e) => setLibraryQuery(e.target.value)}
                    placeholder="Search your library"
                    enterKeyHint="search"
                    style={{
                      flex: 1,
                      border: "none",
                      outline: "none",
                      background: "transparent",
                      color: C.text,
                      // 16px minimum — iOS Safari zooms focused inputs under 16px
                      fontSize: 16,
                      fontFamily: "inherit",
                      minWidth: 0,
                      WebkitTextSizeAdjust: "100%",
                    }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLibrarySearchOpen(false);
                    setLibraryQuery("");
                  }}
                  aria-label="Close search"
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 999,
                    border: `1px solid ${C.border}`,
                    background: C.surface,
                    color: C.text,
                    cursor: "pointer",
                    display: "grid",
                    placeItems: "center",
                    flexShrink: 0,
                    fontSize: 18,
                    fontFamily: "inherit",
                  }}
                >
                  ×
                </button>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  gap: 8,
                  marginTop: 10,
                  marginBottom: 10,
                }}
              >
                <button
                  type="button"
                  onClick={() => setLibrarySearchOpen(true)}
                  aria-label="Search library"
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 999,
                    border: `1px solid ${C.border}`,
                    background: C.surface,
                    color: C.text,
                    cursor: "pointer",
                    display: "grid",
                    placeItems: "center",
                    flexShrink: 0,
                    padding: 0,
                  }}
                >
                  <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-3.5-3.5" />
                  </svg>
                </button>
              </div>
            )}
            <div className="ap-seg" role="tablist" style={{ color: C.text }}>
              {(
                [
                  ["songs", "Songs"],
                  ["beats", "Beats"],
                  ["recordings", "Recordings"],
                ] as const
              ).map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={libraryTab === k}
                  onClick={() => setLibraryTab(k)}
                >
                  {l}
                </button>
              ))}
            </div>
            {libraryTab === "songs" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {beatPlayError && (
                  <p style={{ color: "#E07070", fontSize: 13, margin: 0 }}>{beatPlayError}</p>
                )}
                {loading && <SkeletonRows count={4} />}
                {!loading && projects.filter((p) => isFinishedSong(p) && matchesLibraryQuery(p)).length === 0 && (
                  libraryQuery.trim() ? (
                    <p style={{ color: C.textMuted, fontSize: 14, textAlign: "center", padding: "24px 12px" }}>
                      No songs match “{libraryQuery.trim()}”
                    </p>
                  ) : (
                  <EmptyState
                    scene="songs"
                    title="No finished songs yet"
                    description="Record your sections, preview the full arrangement, then Produce — masters land here."
                    action={
                      <button type="button" style={ctaBtn} onClick={() => router.push("/app/studio")}>
                        Make a song
                      </button>
                    }
                  />
                  )
                )}
                <div className="ap-tracks ap-tracks-grid">
                {projects
                  .filter((p) => isFinishedSong(p) && matchesLibraryQuery(p))
                  .flatMap((p) => {
                    const masters =
                      p.masters && p.masters.length > 0
                        ? p.masters
                        : p.has_master
                          ? [
                              {
                                job_id: "",
                                version: 1,
                                audio_path: "",
                                completed_at: p.updated_at || null,
                                engine_version: null,
                              } as MasterVersion,
                            ]
                          : [];
                    const total = Math.max(masters.length, 1);
                    return masters.map((m) => {
                      // Every produce is its own song version: "<title> V<n>"
                      const vLabel = m.version_label || `V${m.version}`;
                      const label = m.title || `${p.title} ${vLabel}`;
                      const when = m.completed_at
                        ? new Date(m.completed_at).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : null;
                      const eng = m.engine_version ? ` · ${m.engine_version}` : "";
                      const meta = [
                        total > 1 ? `Version ${m.version} of ${total}` : "Song ready",
                        when,
                        [p.genre, p.mood].filter(Boolean).join(" · ") || null,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <TrackCard
                          key={`${p.id}-${m.job_id || m.version}`}
                          p={p}
                          title={label}
                          subtitle={[p.genre, p.mood].filter(Boolean).join(" · ") || (total > 1 ? `${vLabel} of ${total}` : "Song ready")}
                          pill={vLabel}
                          isPlaying={activeId === `master:${p.id}:${m.job_id || `v${m.version}`}` && audioIsPlaying}
                          busy={loadingPlayId === `master:${p.id}:${m.job_id || `v${m.version}`}`}
                          onPlay={() =>
                            void togglePlayMaster(`master:${p.id}:${m.job_id || `v${m.version}`}`, p.id, {
                              ...(m.job_id ? { jobId: m.job_id } : { version: m.version }),
                              title: label,
                              subtitle: meta + eng,
                              seed: label || p.id,
                            })
                          }
                          onMore={() =>
                            setProjectMenu({
                              id: p.id,
                              title: label,
                              meta: meta + eng,
                              isReady: true,
                              ...(m.job_id ? { jobId: m.job_id } : {}),
                              version: m.version,
                            })
                          }
                        />
                      );
                    });
                  })}
                </div>
              </div>
            )}
            {libraryTab === "beats" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {loading && <SkeletonRows count={4} />}
                {!loading && projects.filter((p) => p.has_beat && matchesLibraryQuery(p)).length === 0 && (
                  libraryQuery.trim() ? (
                    <p style={{ color: C.textMuted, fontSize: 14, textAlign: "center", padding: "24px 12px" }}>
                      No beats match “{libraryQuery.trim()}”
                    </p>
                  ) : (
                  <EmptyState
                    scene="beats"
                    title="No beats yet"
                    description="Generate an AI instrumental or upload your own — every beat becomes a session."
                    action={
                      <button type="button" style={ctaBtn} onClick={() => router.push("/app/studio")}>
                        Create a beat
                      </button>
                    }
                  />
                  )
                )}
                {beatPlayError && (
                  <p style={{ color: "#E07070", fontSize: 13, margin: 0 }}>{beatPlayError}</p>
                )}
                <div className="ap-tracks ap-tracks-grid">
                  {projects
                    .filter((p) => p.has_beat && matchesLibraryQuery(p))
                    .map((p) => (
                      <BeatTrackCard key={p.id} p={p} />
                    ))}
                </div>
                <BeatActionsSheet
                  open={Boolean(beatMenu)}
                  title={beatMenu?.title || "Beat"}
                  subtitle={beatMenu?.meta}
                  onClose={() => setBeatMenu(null)}
                  items={
                    beatMenu
                      ? [
                          {
                            key: "booth",
                            icon: "booth",
                            label: "Open Booth",
                            onClick: () => router.push(`/app/studio/${beatMenu.id}`),
                          },
                          {
                            key: "console",
                            icon: "console",
                            label: "Open Console",
                            onClick: () => router.push(`/app/console/${beatMenu.id}`),
                          },
                          {
                            key: "download",
                            icon: "download",
                            label: "Download beat",
                            onClick: () => void downloadBeatFile(beatMenu.id, beatMenu.title),
                          },
                          {
                            key: "delete",
                            icon: "delete",
                            label: deletingId === beatMenu.id ? "Deleting…" : "Delete",
                            danger: true,
                            disabled: deletingId === beatMenu.id,
                            onClick: () => void deleteProject(beatMenu.id, beatMenu.title),
                          },
                        ]
                      : []
                  }
                />
              </div>
            )}
            {libraryTab === "recordings" && (
              <div className="dash-project-grid ap-tracks ap-tracks-grid">
                {loading && <SkeletonCardGrid count={4} />}
                {!loading &&
                  projects.filter(
                    (p) =>
                      !isFinishedSong(p) &&
                      ["recording", "in_progress", "blueprint_ready", "planned", "beat_ready"].includes(
                        p.status
                      ) &&
                      matchesLibraryQuery(p)
                  ).length === 0 && (
                    <div style={{ gridColumn: "1 / -1" }}>
                      <EmptyState
                        scene="recordings"
                        title="Your voice belongs here"
                        description="Every take you record in a session shows up when you open that project. Grab headphones and hit Record."
                        action={
                          <button type="button" style={ctaBtn} onClick={() => router.push("/app/studio")}>
                            Start a session
                          </button>
                        }
                      />
                    </div>
                  )}
                {projects
                  .filter(
                    (p) =>
                      !isFinishedSong(p) &&
                      ["recording", "in_progress", "blueprint_ready", "planned", "beat_ready"].includes(
                        p.status
                      ) &&
                      matchesLibraryQuery(p)
                  )
                  .map((p) => (
                    <HomeProjectCard key={p.id} p={p} meta={`Session · ${p.status}`} />
                  ))}
              </div>
            )}
          </>
        )}

        {tab === "profile" && !profileReady && (
          <div style={{ width: "100%", maxWidth: 520, margin: "0 auto", padding: "40px 16px", display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
            <div className="ap-skel" style={{ width: 108, height: 108, borderRadius: "50%" }} />
            <div className="ap-skel" style={{ width: 160, height: 26, borderRadius: 8 }} />
            <div className="ap-skel" style={{ width: 100, height: 16, borderRadius: 6 }} />
            <div className="ap-skel" style={{ width: 240, height: 18, borderRadius: 6 }} />
            <div className="ap-skel" style={{ width: "100%", height: 50, borderRadius: 25, marginTop: 16 }} />
            <SkeletonRows count={3} />
          </div>
        )}
        {tab === "profile" && profileReady && (
          <div
            style={{
              width: "100%",
              maxWidth: 520,
              margin: "0 auto",
              paddingBottom: "calc(24px + env(safe-area-inset-bottom, 0px))",
            }}
          >
            {(() => {
              const beatCount = projects.filter((p) => p.has_beat).length;
              const songCount = projects.filter((p) => isFinishedSong(p)).length;
              const sessionCount = projects.length;
              const handle =
                (userEmail && userEmail.split("@")[0]) ||
                userName.toLowerCase().replace(/\s+/g, "") ||
                "artist";
              const planLabel = (userPlan || "Free").trim();
              const isFree =
                !planLabel ||
                planLabel.toLowerCase() === "free" ||
                planLabel.toLowerCase() === "trial";
              const needsGenre = !userGenre;
              const needsFirstBeat = beatCount === 0;
              const completeSteps = [
                needsGenre
                  ? {
                      key: "genre",
                      title: "Add your primary genre",
                      sub: "Helps AP match your sound",
                      action: () => {
                        setEditName(userName);
                        setEditGenre(userGenre || "");
                        setEditProfileOpen(true);
                        setProfileSubView("main");
                      },
                    }
                  : null,
                needsFirstBeat
                  ? {
                      key: "beat",
                      title: "Create your first beat",
                      sub: "Open Studio and generate or upload",
                      action: () => router.push("/app/studio"),
                    }
                  : null,
              ].filter(Boolean) as Array<{
                key: string;
                title: string;
                sub: string;
                action: () => void;
              }>;

              const settingsRow = (
                label: string,
                opts?: {
                  sub?: string;
                  onClick?: () => void;
                  href?: string;
                  trailing?: React.ReactNode;
                  danger?: boolean;
                }
              ) => {
                const inner = (
                  <>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: 15,
                          color: opts?.danger ? "#f07167" : C.text,
                        }}
                      >
                        {label}
                      </div>
                      {opts?.sub ? (
                        <div style={{ fontSize: 12, color: C.textMuted, marginTop: 2 }}>{opts.sub}</div>
                      ) : null}
                    </div>
                    {opts?.trailing ?? (
                      <span style={{ color: C.textMuted, fontSize: 18, flexShrink: 0 }}>›</span>
                    )}
                  </>
                );
                const style: React.CSSProperties = {
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "14px 16px",
                  width: "100%",
                  textAlign: "left",
                  background: "transparent",
                  border: "none",
                  borderBottom: `1px solid ${C.border}`,
                  color: "inherit",
                  textDecoration: "none",
                  cursor: "pointer",
                  fontFamily: "inherit",
                  boxSizing: "border-box",
                };
                if (opts?.href) {
                  return (
                    <Link key={label} href={opts.href} style={style}>
                      {inner}
                    </Link>
                  );
                }
                return (
                  <button key={label} type="button" style={style} onClick={opts?.onClick}>
                    {inner}
                  </button>
                );
              };

              if (profileSubView === "settings") {
                return (
                  <>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        marginBottom: 18,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setProfileSubView("main")}
                        aria-label="Back to profile"
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: 999,
                          border: `1px solid ${C.border}`,
                          background: C.surface,
                          color: C.text,
                          cursor: "pointer",
                          fontSize: 18,
                          fontFamily: "inherit",
                        }}
                      >
                        ←
                      </button>
                      <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: C.text }}>
                        Settings & preferences
                      </h1>
                    </div>

                    <div
                      style={{
                        borderRadius: 18,
                        border: `1px solid ${C.border}`,
                        background: C.surface,
                        overflow: "hidden",
                        marginBottom: 16,
                      }}
                    >
                      {settingsRow("Edit Profile", {
                        onClick: () => {
                          setEditName(userName);
                          setEditGenre(userGenre || "");
                          setEditProfileOpen(true);
                          setProfileSubView("main");
                        },
                      })}
                      {settingsRow("Account", {
                        sub: userEmail || undefined,
                        onClick: () => {
                          setEditName(userName);
                          setEditGenre(userGenre || "");
                          setEditProfileOpen(true);
                          setProfileSubView("main");
                        },
                      })}
                      {settingsRow("AP Credits", {
                        sub:
                          creditBalance == null
                            ? "Production capacity wallet"
                            : `${creditBalance.toLocaleString()} available · never expire`,
                        onClick: () => setSubscribeOpen(true),
                      })}
                      {settingsRow("My Subscription", {
                        sub: isFree ? "Free plan" : planLabel,
                        onClick: () => setSubscribeOpen(true),
                        trailing: isFree ? (
                          <span
                            style={{
                              flexShrink: 0,
                              fontSize: 12,
                              fontWeight: 700,
                              padding: "6px 10px",
                              borderRadius: 999,
                              background: "linear-gradient(135deg, #7B5CFF, #E060C0)",
                              color: "#fff",
                            }}
                          >
                            Upgrade now
                          </span>
                        ) : (
                          <span style={{ color: C.textMuted, fontSize: 18 }}>›</span>
                        ),
                      })}
                      {settingsRow("My Downloads", {
                        sub: "Beats & masters you saved",
                        onClick: () => selectTab("library"),
                      })}
                      {settingsRow("How Studio works", {
                        sub: "Quick product tour",
                        onClick: () => window.dispatchEvent(new Event("studio-tour-start")),
                      })}
                      {settingsRow("Notifications", {
                        sub: "Coming soon",
                        onClick: () => setProfileMsg("Notifications settings coming soon"),
                      })}
                      {settingsRow("Privacy", {
                        href: "/privacy",
                      })}
                      {settingsRow("Terms of use", {
                        href: "/terms",
                      })}
                      {settingsRow("Report a problem", {
                        href: "mailto:support@apstudio.site?subject=AP%20Studio%20report",
                      })}
                      {settingsRow("Support", {
                        href: "mailto:support@apstudio.site",
                      })}
                      {isAdmin &&
                        settingsRow("Admin dashboard", {
                          sub: "Internal metrics",
                          href: "/app/admin",
                        })}
                      <button
                        type="button"
                        onClick={signOut}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 12,
                          padding: "14px 16px",
                          width: "100%",
                          textAlign: "left",
                          background: "transparent",
                          border: "none",
                          color: "#f07167",
                          fontWeight: 650,
                          fontSize: 15,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        Log out
                      </button>
                    </div>

                    {isFree && (
                      <button
                        type="button"
                        onClick={() => setSubscribeOpen(true)}
                        style={{
                          width: "100%",
                          padding: "14px 16px",
                          borderRadius: 14,
                          border: "none",
                          background: `linear-gradient(180deg, #D9962E, ${C.brass})`,
                          color: "#1A1208",
                          fontWeight: 750,
                          fontSize: 15,
                          cursor: "pointer",
                          fontFamily: "inherit",
                          marginBottom: 8,
                        }}
                      >
                        Choose a plan & upgrade
                      </button>
                    )}
                  </>
                );
              }

              // —— Main profile (Suno-style) ——
              return (
                <>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "flex-end",
                      marginBottom: 8,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setProfileSubView("settings")}
                      aria-label="Settings"
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: 999,
                        border: `1px solid ${C.border}`,
                        background: C.surface,
                        color: C.text,
                        cursor: "pointer",
                        display: "grid",
                        placeItems: "center",
                        fontFamily: "inherit",
                        padding: 0,
                      }}
                    >
                      <IconSettingsCog size={20} color={C.text} />
                    </button>
                  </div>

                  <div style={{ textAlign: "center", marginBottom: 20 }}>
                    <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
                      <ArtistAvatar
                        seed={stableAvatarSeed({ userId, email: userEmail, name: userName })}
                        size={96}
                      />
                    </div>
                    <div
                      style={{
                        fontSize: 24,
                        fontWeight: 750,
                        color: C.text,
                        letterSpacing: -0.02,
                      }}
                    >
                      {userName}
                    </div>
                    <div style={{ fontSize: 14, color: C.textMuted, marginTop: 4 }}>@{handle}</div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "center",
                        gap: 18,
                        marginTop: 12,
                        fontSize: 13,
                        color: C.textMuted,
                        flexWrap: "wrap",
                      }}
                    >
                      <span>
                        <strong style={{ color: C.text }}>{beatCount}</strong> beats
                      </span>
                      <span>
                        <strong style={{ color: C.text }}>{songCount}</strong> songs
                      </span>
                      <span>
                        <strong style={{ color: C.text }}>{sessionCount}</strong> sessions
                      </span>
                    </div>
                    {userGenre ? (
                      <div style={{ fontSize: 12.5, color: C.textMuted, marginTop: 8 }}>{userGenre}</div>
                    ) : null}
                    <div
                      style={{
                        marginTop: 10,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "4px 10px",
                        borderRadius: 999,
                        background: isFree ? "rgba(255,255,255,0.06)" : "rgba(231,169,97,0.14)",
                        border: `1px solid ${isFree ? C.border : C.brassLine || C.brass}`,
                        fontSize: 12,
                        fontWeight: 650,
                        color: isFree ? C.textMuted : C.brass,
                      }}
                    >
{isFree ? "Free plan" : planLabel}
                      {creditBalance != null ? ` · ${creditBalance.toLocaleString()} credits` : ""}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setEditName(userName);
                      setEditGenre(userGenre || "");
                      setEditProfileOpen(true);
                      setProfileMsg(null);
                    }}
                    style={{
                      ...secondary,
                      width: "100%",
                      marginBottom: 16,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 8,
                      borderRadius: 999,
                      padding: "12px 16px",
                    }}
                  >
                    ✎ Edit Profile
                  </button>

                  {isFree && (
                    <button
                      type="button"
                      onClick={() => setSubscribeOpen(true)}
                      style={{
                        width: "100%",
                        marginBottom: 20,
                        padding: "13px 16px",
                        borderRadius: 14,
                        border: "none",
                        background: "linear-gradient(135deg, #7B5CFF, #E060C0)",
                        color: "#fff",
                        fontWeight: 750,
                        fontSize: 14.5,
                        cursor: "pointer",
                        fontFamily: "inherit",
                        boxShadow: "0 8px 24px rgba(123,92,255,0.25)",
                      }}
                    >
                      Upgrade — choose a plan
                    </button>
                  )}

                  {profileMsg && (
                    <p
                      style={{
                        fontSize: 13,
                        color: profileMsg.includes("updated") || profileMsg.includes("soon") ? C.brass : "#f07167",
                        margin: "0 0 12px",
                        textAlign: "center",
                      }}
                    >
                      {profileMsg}
                    </p>
                  )}

                  {editProfileOpen && (
                    <div
                      style={{
                        padding: 16,
                        borderRadius: 18,
                        background: C.surface,
                        border: `1px solid ${C.border}`,
                        marginBottom: 20,
                      }}
                    >
                      <div style={{ fontWeight: 650, fontSize: 14, marginBottom: 12, color: C.text }}>
                        Edit profile
                      </div>
                      <label style={{ display: "block", fontSize: 12, color: C.textMuted, marginBottom: 6 }}>
                        Display name
                      </label>
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        maxLength={64}
                        style={{
                          width: "100%",
                          boxSizing: "border-box",
                          padding: "12px 14px",
                          borderRadius: 12,
                          border: `1px solid ${C.border}`,
                          background: C.bgDeep || C.bg,
                          color: C.text,
                          fontSize: 15,
                          marginBottom: 12,
                          fontFamily: "inherit",
                        }}
                      />
                      <label style={{ display: "block", fontSize: 12, color: C.textMuted, marginBottom: 6 }}>
                        Primary genre
                      </label>
                      <input
                        value={editGenre}
                        onChange={(e) => setEditGenre(e.target.value)}
                        placeholder="e.g. R&B, Afrobeats, Drill"
                        maxLength={48}
                        style={{
                          width: "100%",
                          boxSizing: "border-box",
                          padding: "12px 14px",
                          borderRadius: 12,
                          border: `1px solid ${C.border}`,
                          background: C.bgDeep || C.bg,
                          color: C.text,
                          fontSize: 15,
                          marginBottom: 14,
                          fontFamily: "inherit",
                        }}
                      />
                      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          disabled={profileSaving}
                          onClick={() => void saveProfile()}
                          style={{
                            ...primary,
                            flex: 1,
                            minWidth: 120,
                            padding: "12px 16px",
                            opacity: profileSaving ? 0.7 : 1,
                          }}
                        >
                          {profileSaving ? "Saving…" : "Save"}
                        </button>
                        <button
                          type="button"
                          disabled={profileSaving}
                          onClick={() => {
                            setEditProfileOpen(false);
                            setProfileMsg(null);
                          }}
                          style={{ ...secondary, flex: 1, minWidth: 100, padding: "12px 16px" }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {completeSteps.length > 0 && (
                    <div style={{ marginBottom: 22 }}>
                      <div style={{ fontWeight: 700, fontSize: 16, color: C.text, marginBottom: 4 }}>
                        Complete Your Profile
                      </div>
                      <div style={{ fontSize: 12.5, color: C.textMuted, marginBottom: 10 }}>
                        Step {3 - completeSteps.length} of 3
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {completeSteps.map((step) => (
                          <button
                            key={step.key}
                            type="button"
                            onClick={step.action}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 12,
                              padding: "14px 16px",
                              borderRadius: 14,
                              border: `1px solid ${C.border}`,
                              background: C.surface,
                              color: C.text,
                              textAlign: "left",
                              cursor: "pointer",
                              fontFamily: "inherit",
                              width: "100%",
                            }}
                          >
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontWeight: 650, fontSize: 14 }}>{step.title}</div>
                              <div style={{ fontSize: 12, color: C.textMuted, marginTop: 2 }}>{step.sub}</div>
                            </div>
                            <span style={{ color: C.textMuted, fontSize: 18 }}>›</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Songs */}
                  <div style={{ marginBottom: 22 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        justifyContent: "space-between",
                        marginBottom: 10,
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: 16, color: C.text }}>Songs</div>
                      <span style={{ fontSize: 12, color: C.textMuted }}>{songCount} published</span>
                    </div>
                    {songCount === 0 ? (
                      <div
                        style={{
                          position: "relative",
                          borderRadius: 16,
                          border: `1px solid ${C.border}`,
                          background: C.surface,
                          padding: "28px 16px",
                          textAlign: "center",
                          overflow: "hidden",
                        }}
                      >
                        <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 12 }}>
                          No songs published yet
                        </div>
                        <button
                          type="button"
                          onClick={() => selectTab("library")}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "10px 16px",
                            borderRadius: 999,
                            border: "none",
                            background: C.text,
                            color: C.bgDeep || "#0a0a0c",
                            fontWeight: 700,
                            fontSize: 13,
                            cursor: "pointer",
                            fontFamily: "inherit",
                          }}
                        >
                          ♪ Browse your songs
                        </button>
                      </div>
                    ) : (
                      <div className="ap-tracks ap-tracks-grid">
                        {projects
                          .filter((p) => isFinishedSong(p))
                          .slice(0, 8)
                          .map((p) => (
                            <HomeProjectCard key={p.id} p={p} meta={`Song · ${p.genre || p.status}`} />
                          ))}
                      </div>
                    )}
                  </div>

                  {/* Beats */}
                  <div style={{ marginBottom: 22 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        justifyContent: "space-between",
                        marginBottom: 10,
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: 16, color: C.text }}>Beats</div>
                      <span style={{ fontSize: 12, color: C.textMuted }}>{beatCount} generated</span>
                    </div>
                    {beatCount === 0 ? (
                      <div
                        style={{
                          borderRadius: 16,
                          border: `1px solid ${C.border}`,
                          background: C.surface,
                          padding: "24px 16px",
                          textAlign: "center",
                        }}
                      >
                        <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 12 }}>
                          No beats yet
                        </div>
                        <button
                          type="button"
                          onClick={() => router.push("/app/studio")}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "10px 16px",
                            borderRadius: 999,
                            border: "none",
                            background: `linear-gradient(180deg, #D9962E, ${C.brass})`,
                            color: "#1A1208",
                            fontWeight: 700,
                            fontSize: 13,
                            cursor: "pointer",
                            fontFamily: "inherit",
                          }}
                        >
                          Create a beat
                        </button>
                      </div>
                    ) : (
                      <div className="ap-tracks ap-tracks-grid">
                        {projects
                          .filter((p) => p.has_beat)
                          .slice(0, 8)
                          .map((p) => (
                            <BeatTrackCard key={p.id} p={p} />
                          ))}
                        {beatCount > 8 && (
                          <button
                            type="button"
                            onClick={() => router.push("/app/studio")}
                            style={{
                              ...secondary,
                              width: "100%",
                              marginTop: 4,
                              gridColumn: "1 / -1",
                            }}
                          >
                            See all in Studio
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        )}


      </div>

        
        <BeatActionsSheet
          open={Boolean(projectMenu)}
          title={projectMenu?.title || "Project"}
          subtitle={projectMenu?.meta}
          onClose={() => setProjectMenu(null)}
          items={
            projectMenu
              ? [
                  {
                    key: "booth",
                    icon: "booth",
                    label: "Open Booth",
                    onClick: () => router.push(`/app/studio/${projectMenu.id}`),
                  },
                  {
                    key: "console",
                    icon: "console",
                    label: "Open Console",
                    onClick: () => router.push(`/app/console/${projectMenu.id}`),
                  },
                  {
                    key: "cover",
                    icon: "image",
                    label: "Change cover art",
                    onClick: () => {
                      const id = projectMenu.id;
                      const input = document.getElementById(
                        "project-cover-file-input"
                      ) as HTMLInputElement | null;
                      if (!input) return;
                      input.onchange = async () => {
                        const file = input.files?.[0];
                        input.value = "";
                        if (!file || !file.type.startsWith("image/")) return;
                        try {
                          const dataUrl = await fileToCoverDataUrl(file);
                          await updateProjectCover(id, dataUrl);
                        } catch (e) {
                          alert(e instanceof Error ? e.message : "Could not update cover");
                        }
                      };
                      input.click();
                    },
                  },
                  ...(projectMenu.isReady
                    ? [
                        {
                          key: "download",
                          icon: "download",
                          label: "Download song",
                          onClick: () =>
                            setDownloadModal({
                              id: projectMenu.id,
                              title: projectMenu.title,
                              jobId: projectMenu.jobId,
                              version: projectMenu.version,
                            }),
                        },
                      ]
                    : []),
                  {
                    key: "delete",
                    icon: "delete",
                    label: deletingId === projectMenu.id ? "Deleting…" : "Delete",
                    danger: true,
                    disabled: deletingId === projectMenu.id,
                    onClick: () => void deleteProject(projectMenu.id, projectMenu.title),
                  },
                ]
              : []
          }
        />


      
      <LibraryMiniPlayer
        open={tab === "library" && Boolean(activeId) && !fullPlayerOpen}
        title={trackMeta?.title || "Now playing"}
        subtitle={
          trackMeta?.subtitle ||
          (duration > 0
            ? `${formatAudioTime(currentTime)} / ${formatAudioTime(duration)}`
            : undefined)
        }
        seed={trackMeta?.seed}
        isPlaying={audioIsPlaying}
        loading={Boolean(loadingPlayId)}
        currentTime={currentTime}
        duration={duration}
        onTogglePlay={togglePauseAudio}
        onSeek={seek}
        onSkip={skip}
        onClose={() => {
          setFullPlayerOpen(false);
          stop();
        }}
        onExpand={() => setFullPlayerOpen(true)}
      />

      <LibraryFullPlayer
        open={tab === "library" && Boolean(activeId) && fullPlayerOpen}
        title={trackMeta?.title || "Now playing"}
        subtitle={trackMeta?.subtitle || "AP Studio"}
        seed={trackMeta?.seed}
        isPlaying={audioIsPlaying}
        loading={Boolean(loadingPlayId)}
        currentTime={currentTime}
        duration={duration}
        onTogglePlay={togglePauseAudio}
        onSeek={seek}
        onSkip={skip}
        onClose={() => setFullPlayerOpen(false)}
        onDownload={
          activeId && String(activeId).startsWith("master:")
            ? () => {
                // activeId = master:projectId:jobOrVersion
                const parts = String(activeId).split(":");
                const projectId = parts[1];
                const rest = parts.slice(2).join(":");
                if (!projectId) return;
                const opts =
                  rest.startsWith("v") && !rest.includes("-")
                    ? { version: Number(rest.slice(1)) || 1 }
                    : rest
                      ? { jobId: rest }
                      : undefined;
                setFullPlayerOpen(false);
                setDownloadModal({
                  id: projectId,
                  title: trackMeta?.title || "song",
                  jobId: opts && "jobId" in opts ? opts.jobId : undefined,
                  version: opts && "version" in opts ? opts.version : undefined,
                });
              }
            : undefined
        }
      />

            <ApPaywall
        open={subscribeOpen}
        onClose={() => setSubscribeOpen(false)}
        showSessionUnlock={false}
        creditBalance={creditBalance}
        colors={{
          text: C.text,
          textMuted: C.textMuted,
          surface: C.surface,
          border: C.border,
          accent: C.brass,
          bg: C.bgDeep || C.bg,
        }}
        onUnlocked={() => {
          setSubscribeOpen(false);
          setUserPlan("Artist");
          setProfileMsg("Plan updated");
          setTimeout(() => setProfileMsg(null), 2500);
        }}
      />

      <ApPaywall
        open={paywallOpen}
        onClose={() => {
          setPaywallOpen(false);
          setPaywallProject(null);
        }}
        songTitle={paywallProject?.title}
        projectId={paywallProject?.id}
        colors={{
          text: C.text,
          textMuted: C.textMuted,
          surface: C.surface,
          border: C.border,
          accent: C.brass,
          bg: C.bg || C.surface,
        }}
        onUnlocked={() => {
          setPaywallOpen(false);
          if (paywallProject) {
            setDownloadModal({
              id: paywallProject.id,
              title: paywallProject.title,
              jobId: paywallProject.jobId,
              version: paywallProject.version,
            });
          }
          setPaywallProject(null);
        }}
      />

      {downloadModal &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Download format"
            className="ap-sheet-backdrop"
            onClick={() => !downloadBusy && setDownloadModal(null)}
            style={{ zIndex: 230 }}
          >
            <div className="ap-sheet" onClick={(e) => e.stopPropagation()}>
              <h2 className="ap-sheet-title">Download</h2>
              <p className="ap-sheet-sub">
                Choose a format for “{downloadModal.title || "your song"}”. The file will save to your device.
              </p>
              <button
                type="button"
                className="ap-sheet-btn primary"
                disabled={downloadBusy}
                onClick={() => void runDownload(downloadModal.id, downloadModal.title, "wav", { jobId: downloadModal.jobId, version: downloadModal.version })}
              >
                {downloadBusy ? "Downloading…" : "WAV — full quality"}
              </button>
              <button
                type="button"
                className="ap-sheet-btn"
                disabled={downloadBusy}
                onClick={() => void runDownload(downloadModal.id, downloadModal.title, "mp3", { jobId: downloadModal.jobId, version: downloadModal.version })}
              >
                {downloadBusy ? "Downloading…" : "MP3 — smaller file"}
              </button>
              <button
                type="button"
                className="ap-sheet-btn ghost"
                disabled={downloadBusy}
                onClick={() => setDownloadModal(null)}
              >
                Cancel
              </button>
            </div>
          </div>,
          document.body
        )}
      {beatPay && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Download this beat"
          className="ap-sheet-backdrop"
          style={{ zIndex: 95 }}
          onClick={() => !beatPayBusy && setBeatPay(null)}
        >
          <div className="ap-sheet" onClick={(e) => e.stopPropagation()}>
            <h2 className="ap-sheet-title">Download this beat</h2>
            <p className="ap-sheet-sub">Pay for this beat to download the file.</p>
            <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: "-0.03em", margin: "0 0 20px" }}>
              {beatPay.currency === "NGN" && beatPay.chargeMajor ? `₦${beatPay.chargeMajor.toLocaleString()}` : `$${beatPay.amountUsd.toFixed(2)}`}
            </div>
            <button
              type="button"
              className="ap-sheet-btn primary"
              disabled={beatPayBusy}
              onClick={() => void startBeatCheckout()}
            >
              {beatPayBusy ? "Starting payment…" : `Pay $${beatPay.amountUsd.toFixed(2)}`}
            </button>
            <button
              type="button"
              className="ap-sheet-btn ghost"
              disabled={beatPayBusy}
              onClick={() => setBeatPay(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

    </AppShell>
    </>
  );
}


export default function StudioAppPage() {
  return (
    <Suspense
      fallback={<FullPageLoader />}
    >
      <AppInner />
    </Suspense>


  );
}
