"use client";

/**
 * Naming (do not drift):
 * - Studio  = product hub / session list (/app/studio) — top-level nav
 * - Booth   = guided recording for a project (/app/studio/[id])
 * - Console = AI-DAW timeline for a project (/app/console/[id])
 * Shared data: recording_tasks, sections, takes — one source of truth.
 */

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  startTransition,
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { STUDIO_LOGO_URL } from "@/lib/brand";
import { useTheme } from "@/lib/theme";
import { PwaInstallButton } from "@/components/pwa-install";
import { ProductTour, useProductTour } from "@/components/product-tour";
import { AppUsageAnalytics } from "@/components/product-analytics";
import { AppIntro } from "@/components/app-intro";
import { ArtistAvatar } from "@/components/artist-avatar";
import {
  IconBell,
  IconInvitePerson,
  InviteFriendsSheet,
  NotificationsPanel,
  HeaderIconButton,
} from "@/components/invite-notifications";

function IconHome({ size = 20, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5.5v-6h-3v6H5a1 1 0 0 1-1-1v-9.5Z"
        stroke={color}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconStudio({ size = 20, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="3" y="6" width="18" height="12" rx="2" stroke={color} strokeWidth="1.8" />
      <path d="M7 10h4M7 14h6" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function IconBooth({ size = 20, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="9" y="2" width="6" height="11" rx="3" stroke={color} strokeWidth="1.8" />
      <path d="M5 11a7 7 0 0 0 14 0" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
      <path d="M12 18v3M9 21h6" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function IconLibrary({ size = 20, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="m16 6 4 14M12 6v14M8 8v12M4 4v16" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function IconProfile({ size = 20, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="8" r="3.5" stroke={color} strokeWidth="1.8" />
      <path d="M5 19.5c1.8-3.2 4.2-4.5 7-4.5s5.2 1.3 7 4.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export type AppNavKey = "home" | "studio" | "library" | "profile";

/** Dashboard accent used by the mobile bottom nav. */
const NAV_LIME = "#FFFFFF"; // active nav items are white; lime is reserved for small accents

const NAV: { key: AppNavKey; label: string; href: string; Icon: typeof IconHome }[] = [
  { key: "home", label: "Home", href: "/app", Icon: IconHome },
  { key: "studio", label: "Studio", href: "/app/studio", Icon: IconStudio },
  { key: "library", label: "Library", href: "/app?tab=library", Icon: IconLibrary },
  { key: "profile", label: "Profile", href: "/app?tab=profile", Icon: IconProfile },
];

function resolveActive(pathname: string | null, search: string, forced?: AppNavKey): AppNavKey {
  if (forced) return forced;
  if (pathname?.startsWith("/app/studio") || pathname?.startsWith("/app/projects")) return "studio";
  if (pathname === "/app" || pathname === "/app/") {
    const tab = new URLSearchParams(search).get("tab");
    if (tab === "library") return "library";
    if (tab === "profile") return "profile";
    return "home";
  }
  return "home";
}

export function AppShell({
  children,
  active,
  userName,
  userSeed,
  onSignOut,
}: {
  children: ReactNode;
  active?: AppNavKey;
  userName?: string;
  /** Stable seed for generative avatar (email preferred) */
  userSeed?: string;
  onSignOut?: () => void;
}) {
  const avatarSeed = (userSeed || userName || "artist").trim().toLowerCase() || "artist";
  const pathname = usePathname();
  const router = useRouter();
  const { colors: C, mode } = useTheme();
  const tour = useProductTour(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return sessionStorage.getItem("app_sidebar_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [notifOpen, setNotifOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const handle =
    (userName || "artist").toLowerCase().replace(/\s+/g, "") || "artist";

  const toggleSidebar = () => {
    setSidebarCollapsed((c) => {
      const next = !c;
      try {
        sessionStorage.setItem("app_sidebar_collapsed", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // Allow any page to open the tour: tour.start() via custom event or ?tour=1
  useEffect(() => {
    function onStart() {
      tour.start();
    }
    window.addEventListener("studio-tour-start", onStart);
    return () => window.removeEventListener("studio-tour-start", onStart);
  }, [tour.start]);
  const [softTab, setSoftTab] = useState<AppNavKey | null>(null);
  const [pendingNav, setPendingNav] = useState<AppNavKey | "booth" | "console" | null>(null);
  // Prefer soft tab (instant bottom-nav) then URL
  const search =
    typeof window !== "undefined"
      ? window.location.search
      : "";
  const current = softTab || resolveActive(pathname, search, active);
  const visual = pendingNav || current;

  useEffect(() => {
    function onShellTab(e: Event) {
      const tabKey = (e as CustomEvent<{ tab?: AppNavKey }>).detail?.tab;
      if (tabKey === "home" || tabKey === "library" || tabKey === "profile" || tabKey === "studio") {
        setSoftTab(tabKey);
        setPendingNav(null);
      }
    }
    window.addEventListener("ap-shell-tab", onShellTab);
    return () => window.removeEventListener("ap-shell-tab", onShellTab);
  }, []);

  // Clear soft tab when leaving /app shell routes
  useEffect(() => {
    if (!(pathname === "/app" || pathname === "/app/")) {
      setSoftTab(null);
    }
  }, [pathname]);

  // Clear optimistic highlight when the URL catches up
  useEffect(() => {
    setPendingNav(null);
  }, [pathname, active, search]);

  // Warm the common destinations so mobile taps feel instant
  useEffect(() => {
    try {
      router.prefetch("/app");
      router.prefetch("/app/studio");
      router.prefetch("/app?tab=library");
      router.prefetch("/app?tab=profile");
    } catch {
      /* ignore */
    }
  }, [router]);

  const projectPathMatch = pathname.match(/\/app\/(studio|console)\/([^/]+)/);
  const projectIdFromPath = projectPathMatch?.[2] || null;
  const onBoothPage = projectPathMatch?.[1] === "studio";
  const onStudioPage = projectPathMatch?.[1] === "console";
  const tabParam =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("tab")
      : null;
  /** Home hub only — logo + wordmark. Everywhere else: page name (Suno/Mureka style). */
  const isHomeShell =
    (pathname === "/app" || pathname === "/app/") &&
    (!tabParam || tabParam === "home") &&
    !projectIdFromPath;
  const mobileHeaderTitle = (() => {
    if (onBoothPage) return "Booth";
    if (onStudioPage) return "Console";
    if (pathname?.startsWith("/app/studio")) return "Studio";
    if (visual === "library" || tabParam === "library") return "Library";
    if (visual === "profile" || tabParam === "profile") return "Profile";
    if (visual === "studio") return "Studio";
    return "Studio";
  })();

  const go = useCallback(
    (key: AppNavKey, href: string) => {
      const onAppShell =
        pathname === "/app" || pathname === "/app/" || pathname?.startsWith("/app?");

      // Already on target — no-op
      if (
        (key === "home" && current === "home" && onAppShell) ||
        (key === "library" && current === "library" && onAppShell) ||
        (key === "profile" && current === "profile" && onAppShell) ||
        (key === "studio" && current === "studio" && pathname === "/app/studio")
      ) {
        return;
      }

      setPendingNav(key);

      // Soft tab switch inside /app — no Next.js route work, instant UI
      if (onAppShell && (key === "home" || key === "library" || key === "profile")) {
        const url =
          key === "home" ? "/app" : key === "library" ? "/app?tab=library" : "/app?tab=profile";
        try {
          window.history.replaceState(
            { ...(window.history.state || {}), as: url, apTab: key },
            "",
            url
          );
        } catch {
          /* ignore */
        }
        setSoftTab(key);
        window.dispatchEvent(new CustomEvent("ap-shell-tab", { detail: { tab: key } }));
        // Background URL sync — do not block UI
        startTransition(() => {
          try {
            router.replace(url, { scroll: false });
          } catch {
            /* ignore */
          }
        });
        return;
      }

      const dest =
        key === "home"
          ? "/app"
          : key === "studio"
            ? "/app/studio"
            : key === "library"
              ? "/app?tab=library"
              : key === "profile"
                ? "/app?tab=profile"
                : href;

      try {
        router.prefetch(dest);
      } catch {
        /* ignore */
      }
      startTransition(() => {
        router.push(dest);
      });
    },
    [current, pathname, router]
  );

  const goProject = useCallback(
    (kind: "booth" | "console", id: string) => {
      const dest = kind === "booth" ? `/app/studio/${id}` : `/app/console/${id}`;
      if (kind === "booth" && onBoothPage) return;
      if (kind === "console" && onStudioPage) return;
      setPendingNav(kind);
      try {
        router.prefetch(dest);
      } catch {
        /* ignore */
      }
      startTransition(() => {
        router.push(dest);
      });
    },
    [onBoothPage, onStudioPage, router]
  );

  const shell: CSSProperties = {
    display: "flex",
    minHeight: "100vh",
    height: "100dvh",
    background: C.bgDeep,
    color: C.text,
    fontFamily: "Inter, system-ui, sans-serif",
  };

  const sidebar: CSSProperties = {
    width: sidebarCollapsed ? 72 : 248,
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    padding: sidebarCollapsed ? "16px 8px 16px" : "20px 14px 16px",
    borderRight: `1px solid ${C.border}`,
    background: mode === "light" ? C.surfaceRaised : C.bgDeep,
    boxShadow: mode === "light" ? "1px 0 0 rgba(55,40,22,0.04)" : "none",
    transition: "width 0.18s ease, padding 0.18s ease",
    overflow: "hidden",
  };

  const brandRow: CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 28,
    paddingLeft: 6,
    paddingRight: 2,
  };

  const brand: CSSProperties = {
    fontFamily: "'IBM Plex Mono', monospace",
    fontSize: 11,
    letterSpacing: 2,
    color: C.brass,
    opacity: 0.95,
    display: "flex",
    alignItems: "center",
  };

  const navItem: CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "10px 12px",
    borderRadius: 10,
    fontSize: 14,
    fontWeight: 500,
    color: C.textMuted,
    border: "1px solid transparent",
    background: "transparent",
    textAlign: "left",
    cursor: "pointer",
    fontFamily: "inherit",
    width: "100%",
  };

  const navActive: CSSProperties = {
    background: C.brassSoft,
    border: `1px solid ${C.brassLine}`,
    color: C.brass,
    fontWeight: 600,
  };

  const sideCard: CSSProperties = {
    marginTop: "auto",
    padding: 12,
    borderRadius: 12,
    background: mode === "light" ? C.surface : "rgba(255,255,255,0.03)",
    border: `1px solid ${C.border}`,
    boxShadow: mode === "light" ? C.cardShadow : "none",
    marginBottom: 12,
  };

  const sideCta: CSSProperties = {
    marginTop: 10,
    width: "100%",
    padding: "9px 12px",
    borderRadius: 10,
    border: "none",
    background: `linear-gradient(180deg, #FFB089, ${C.brass})`,
    color: "#1A1208",
    fontWeight: 600,
    fontSize: 13,
    cursor: "pointer",
    fontFamily: "inherit",
    boxSizing: "border-box",
  };

  const avatar: CSSProperties = {
    width: 36,
    height: 36,
    borderRadius: 999,
    background: `linear-gradient(145deg, ${C.brass}, #B8452A)`,
    color: "#1A1208",
    display: "grid",
    placeItems: "center",
    fontFamily: "Fraunces, Georgia, serif",
    fontSize: 13,
    fontWeight: 600,
    flexShrink: 0,
  };

  const main: CSSProperties = {
    flex: 1,
    minWidth: 0,
    height: "100%",
    overflowY: "auto",
    background:
      mode === "light"
        ? `radial-gradient(ellipse at 50% -15%, rgba(10,143,122,0.12), transparent 48%), radial-gradient(ellipse at 100% 0%, rgba(196,120,32,0.10), transparent 42%), linear-gradient(180deg, ${C.bg} 0%, ${C.bgDeep} 75%)`
        : `linear-gradient(180deg, ${C.bg} 0%, ${C.bgDeep} 45%)`,
    WebkitOverflowScrolling: "touch",
  };

  const mobileAppBar: CSSProperties = {
    /* Visibility controlled by .studio-mobile-appbar CSS (hidden on desktop). */
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 52,
    padding: "8px 14px",
    paddingTop: "calc(8px + env(safe-area-inset-top, 0px))",
    borderBottom: `1px solid ${C.border}`,
    background: mode === "light" ? (C.surfaceRaised || C.bg || "#F7F1E8") : (C.bgDeep || C.bg || "#0B0A0F"),
    boxSizing: "border-box",
  };

  const bottomNav: CSSProperties = {
    position: "fixed",
    left: 0,
    right: 0,
    bottom: 0,
    minHeight: 74,
    height: "auto",
    paddingTop: 8,
    paddingBottom: "calc(8px + env(safe-area-inset-bottom, 0px))",
    background: C.navGlass,
    backdropFilter: "blur(24px) saturate(180%)",
    WebkitBackdropFilter: "blur(24px) saturate(180%)",
    border: "1px solid rgba(255,255,255,0.10)",
    borderRadius: 28,
    boxShadow:
      "inset 0 1px 0 rgba(255,255,255,0.14), inset 0 -1px 0 rgba(0,0,0,0.25), 0 18px 40px -12px rgba(0,0,0,0.65), 0 0 0 1px rgba(0,0,0,0.2)",
    zIndex: 40,
    alignItems: "stretch",
    justifyContent: "space-around",
    boxSizing: "border-box",
  };

  const bottomItem: CSSProperties = {
    WebkitTapHighlightColor: "transparent",
    touchAction: "manipulation",
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    fontSize: 10.5,
    fontFamily: "inherit",
    background: "transparent",
    border: "none",
    cursor: "pointer",
    padding: "6px 0 4px",
    minHeight: 56,
  };

  return (
    <div style={shell}>
      <AppIntro />
      <style>{`
        .studio-sidebar { display: flex; }
        .studio-bottom-nav { display: none; }
        .studio-mobile-appbar { display: none; }
        .studio-main-pad {
          padding-bottom: 40px;
          box-sizing: border-box;
        }
        @media (min-width:900px) {
          .studio-main-pad {
            padding: 28px 32px 48px;
            max-width: 1200px;
            margin: 0 auto;
            width: 100%;
          }
        }
        @media (min-width:1280px) {
          .studio-main-pad {
            padding: 32px 40px 56px;
            max-width: 1280px;
          }
        }
        .studio-main-pad::after {
          content: "";
          display: block;
          width: 100%;
          height: 0;
          pointer-events: none;
        }
        @media (max-width: 899px) {
          .studio-sidebar { display: none !important; }
          .studio-bottom-nav {
            display: flex !important;
            position: fixed !important;
            left: 12px !important;
            right: 12px !important;
            bottom: calc(10px + env(safe-area-inset-bottom, 0px)) !important;
            min-height: 72px !important;
            padding: 6px 8px !important;
            border-radius: 32px !important;
            background: rgba(16,17,24,0.92) !important;
            gap: 4px;
            overflow: visible;
            /* Below modals/sheets/players; above page content */
            z-index: 40 !important;
          }
          .studio-bottom-nav::before {
            content: "";
            position: absolute;
            inset: 0 0 50% 0;
            border-radius: 28px 28px 0 0;
            background: linear-gradient(180deg, rgba(255,255,255,0.09), rgba(255,255,255,0));
            pointer-events: none;
          }
          .studio-bottom-nav > button,
          .studio-bottom-nav > a {
            position: relative;
            border-radius: 22px !important;
            min-height: 54px !important;
            transition: background 220ms ease, color 220ms ease, transform 160ms ease;
          }
          .studio-bottom-nav > button:active,
          .studio-bottom-nav > a:active { transform: scale(0.94); }
          .studio-bottom-nav [aria-current="page"] svg {
            filter: drop-shadow(0 0 6px rgba(255,255,255,0.35));
          }
          .studio-bottom-nav .ap-nav-fab-slot { flex: 1; display: flex; justify-content: center; align-items: flex-start; position: relative; }
          .studio-bottom-nav .ap-nav-fab {
            position: absolute; top: -26px; width: 64px; height: 64px; border-radius: 999px; border: none; cursor: pointer;
            display: grid; place-items: center; background: #FFFFFF; color: #0B0A0F; padding: 0;
            box-shadow: 0 0 0 6px rgba(10,11,16,0.0), 0 12px 30px -6px rgba(255,255,255,0.35);
            transition: transform 160ms ease;
          }
          .studio-bottom-nav .ap-nav-fab:active { transform: scale(0.94); }
          .studio-mobile-appbar {
            display: flex !important;
            visibility: visible !important;
            opacity: 1 !important;
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            /* Below modals; above page content */
            z-index: 45 !important;
            width: 100% !important;
            transform: none !important;
          }
          .studio-main-pad {
            padding-top: calc(56px + env(safe-area-inset-top, 0px) + 10px) !important;
            /* Room for bottom nav (~82px) + its centre button + floating mini player (~72px) + safe area */
            padding-bottom: calc(196px + env(safe-area-inset-bottom, 0px)) !important;
          }
          .studio-main-pad::after {
            height: 16px;
          }
        }
      `}</style>

      <aside className="studio-sidebar" style={sidebar}>
        <div style={{ ...brandRow, justifyContent: sidebarCollapsed ? "center" : "space-between", marginBottom: sidebarCollapsed ? 16 : 28 }}>
          <div style={{ ...brand, gap: 8 }}>
            <img
              src={STUDIO_LOGO_URL}
              alt="AP Studio"
              width={sidebarCollapsed ? 28 : 22}
              height={sidebarCollapsed ? 28 : 22}
              style={{ borderRadius: 6, marginRight: sidebarCollapsed ? 0 : 8, verticalAlign: "middle", objectFit: "cover" }}
            />
            {!sidebarCollapsed && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                AP Studio
                <span
                  style={{
                    padding: "2px 7px",
                    borderRadius: 999,
                    border: `1px solid ${C.border}`,
                    background: mode === "light" ? "rgba(0,0,0,0.04)" : "rgba(255,255,255,0.06)",
                    color: C.textMuted,
                    fontSize: 10,
                    fontWeight: 700,
                    letterSpacing: 0.04,
                    textTransform: "lowercase",
                  }}
                >
                  beta
                </span>
              </span>
            )}
          </div>
          {!sidebarCollapsed && (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <PwaInstallButton compact />
                            <button
                type="button"
                onClick={toggleSidebar}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                style={{
                  background: "none",
                  border: `1px solid ${C.border}`,
                  borderRadius: 8,
                  color: C.textMuted,
                  width: 28,
                  height: 28,
                  cursor: "pointer",
                  fontSize: 14,
                  lineHeight: 1,
                }}
              >
                «
              </button>
            </div>
          )}
        </div>
        {sidebarCollapsed && (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            style={{
              background: "none",
              border: `1px solid ${C.border}`,
              borderRadius: 8,
              color: C.textMuted,
              width: "100%",
              height: 32,
              cursor: "pointer",
              marginBottom: 12,
              fontSize: 14,
            }}
          >
            »
          </button>
        )}
        <nav style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1 }} aria-label="Main">
          {NAV.map(({ key, label, href, Icon }) => {
            const isActive = current === key;
            return (
              <button
                key={key}
                type="button"
                data-tour-nav={key}
                onClick={() => go(key, href)}
                title={label}
                style={{
                  ...navItem,
                  ...(isActive ? navActive : {}),
                  justifyContent: sidebarCollapsed ? "center" : "flex-start",
                  padding: sidebarCollapsed ? "12px 8px" : navItem.padding,
                }}
                aria-current={isActive ? "page" : undefined}
              >
                <Icon size={18} color={isActive ? C.brass : C.textMuted} />
                {!sidebarCollapsed && label}
              </button>
            );
          })}
        </nav>

        {projectIdFromPath && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              marginTop: 12,
              marginBottom: 12,
              paddingTop: 12,
              borderTop: `1px solid ${C.border}`,
            }}
          >
            {!sidebarCollapsed && (
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: "0.08em",
                  color: C.textFaint,
                  padding: "0 8px 4px",
                }}
              >
                THIS SONG
              </div>
            )}
            <button
              type="button"
              title="Booth — record vocals"
              onClick={() => projectIdFromPath && goProject("booth", projectIdFromPath)}
              style={{
                ...navItem,
                ...(onBoothPage ? navActive : {}),
                justifyContent: sidebarCollapsed ? "center" : "flex-start",
                padding: sidebarCollapsed ? "12px 8px" : navItem.padding,
                gap: 10,
              }}
            >
              <IconBooth size={18} color={onBoothPage ? C.brass : C.textMuted} />
              {!sidebarCollapsed && "Booth"}
            </button>
            <button
              type="button"
              title="Console — timeline / mix"
              onClick={() => projectIdFromPath && goProject("console", projectIdFromPath)}
              style={{
                ...navItem,
                ...(onStudioPage ? navActive : {}),
                justifyContent: sidebarCollapsed ? "center" : "flex-start",
                padding: sidebarCollapsed ? "12px 8px" : navItem.padding,
                gap: 10,
              }}
            >
              <IconStudio size={18} color={onStudioPage ? C.brass : C.textMuted} />
              {!sidebarCollapsed && "Console"}
            </button>
          </div>
        )}

        <div
          style={{
            ...sideCard,
            padding: sidebarCollapsed ? 8 : 12,
            display: "flex",
            flexDirection: "column",
            alignItems: sidebarCollapsed ? "center" : "stretch",
            gap: sidebarCollapsed ? 0 : 0,
            overflow: "hidden",
            minWidth: 0,
          }}
        >
          <button
            type="button"
            onClick={() => go("profile", "/app?tab=profile")}
            title={userName || "Profile"}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              justifyContent: sidebarCollapsed ? "center" : "flex-start",
              width: "100%",
              minWidth: 0,
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              fontFamily: "inherit",
              textAlign: "left",
            }}
          >
            <ArtistAvatar seed={avatarSeed} size={sidebarCollapsed ? 40 : 36} />
            {!sidebarCollapsed && (
              <div style={{ minWidth: 0, flex: 1, overflow: "hidden" }}>
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    color: C.text,
                  }}
                >
                  {userName || "Artist"}
                </div>
                <span style={{ fontSize: 11.5, color: C.textFaint }}>Profile</span>
              </div>
            )}
          </button>
          {!sidebarCollapsed && onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              style={{
                background: "none",
                border: "none",
                color: C.textFaint,
                fontSize: 11.5,
                padding: "8px 0 0",
                cursor: "pointer",
                fontFamily: "inherit",
                textAlign: "left",
                width: "100%",
              }}
            >
              Sign out
            </button>
          )}
        </div>
      </aside>

      <main style={main} className="studio-main-pad">
        <header
          className="studio-mobile-appbar"
          style={mobileAppBar}
          role="banner"
          aria-label="App bar"
        >
          {isHomeShell ? (
            <button
              type="button"
              onClick={() => router.push("/app")}
              aria-label="Home"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                minWidth: 0,
                flex: 1,
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
                fontFamily: "inherit",
                textAlign: "left",
              }}
            >
              <img
                src={STUDIO_LOGO_URL}
                alt=""
                width={24}
                height={24}
                style={{
                  borderRadius: 6,
                  objectFit: "cover",
                  flexShrink: 0,
                  boxShadow: mode === "light" ? "0 1px 3px rgba(0,0,0,0.08)" : "none",
                }}
              />
              <span
                style={{
                  fontWeight: 700,
                  fontSize: 15,
                  letterSpacing: "normal",
                  color: C.text,
                  lineHeight: 1,
                }}
              >
                AP Studio
              </span>
              <span
                style={{
                  marginLeft: 2,
                  padding: "2px 8px",
                  borderRadius: 999,
                  border: `1px solid ${C.border}`,
                  background: mode === "light" ? "rgba(0,0,0,0.04)" : "rgba(255,255,255,0.06)",
                  color: C.textMuted,
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: 0.04,
                  textTransform: "lowercase",
                  lineHeight: 1.2,
                  flexShrink: 0,
                }}
              >
                beta
              </span>
            </button>
          ) : (
            <div
              style={{
                flex: 1,
                minWidth: 0,
                display: "flex",
                alignItems: "center",
              }}
            >
              <span
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  color: C.text,
                  letterSpacing: -0.3,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontFamily: "inherit",
                }}
              >
                {mobileHeaderTitle}
              </span>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <HeaderIconButton
              label="Invite friends"
              onClick={() => setInviteOpen(true)}
              colors={C}
            >
              <IconInvitePerson size={17} color={C.text} />
            </HeaderIconButton>
            <HeaderIconButton
              label="Notifications"
              onClick={() => setNotifOpen(true)}
              colors={C}
            >
              <IconBell size={17} color={C.text} />
            </HeaderIconButton>
                        <button
              type="button"
              onClick={() => go("profile", "/app?tab=profile")}
              aria-label="Profile"
              style={{
                width: 32,
                height: 32,
                border: "none",
                cursor: "pointer",
                padding: 0,
                borderRadius: 999,
                background: "transparent",
                display: "grid",
                placeItems: "center",
                overflow: "hidden",
              }}
            >
              <ArtistAvatar seed={avatarSeed} size={32} />
            </button>
          </div>
        </header>

        <AppUsageAnalytics />
        {children}
      </main>

      <ProductTour open={tour.open} onClose={tour.close} index={tour.index} onIndexChange={tour.setIndex} />

      <NotificationsPanel
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        onInvite={() => setInviteOpen(true)}
        colors={C}
      />
      <InviteFriendsSheet
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        userName={userName || "Artist"}
        handle={handle}
        avatarSeed={avatarSeed}
        colors={C}
      />

      <nav className="studio-bottom-nav" style={bottomNav} aria-label="Main">
        {projectIdFromPath ? (
          <>
            <button
              type="button"
              data-tour-nav="home"
              onClick={() => go("home", "/app")}
              style={{
                ...bottomItem,
                color: visual === "home" ? NAV_LIME : C.textFaint,
                fontWeight: visual === "home" ? 600 : 500,
              }}
              aria-current={visual === "home" ? "page" : undefined}
            >
              <IconHome size={22} color={visual === "home" ? NAV_LIME : C.textFaint} />
              Home
            </button>
            <button
              type="button"
              title="Booth — guided recording"
              onClick={() => projectIdFromPath && goProject("booth", projectIdFromPath)}
              style={{
                ...bottomItem,
                color: onBoothPage || pendingNav === "booth" ? NAV_LIME : C.textFaint,
                fontWeight: onBoothPage || pendingNav === "booth" ? 600 : 500,
              }}
              aria-current={onBoothPage ? "page" : undefined}
            >
              <IconBooth size={22} color={onBoothPage || pendingNav === "booth" ? NAV_LIME : C.textFaint} />
              Booth
            </button>
            <button
              type="button"
              title="Console — timeline"
              onClick={() => projectIdFromPath && goProject("console", projectIdFromPath)}
              style={{
                ...bottomItem,
                color: onStudioPage || pendingNav === "console" ? NAV_LIME : C.textFaint,
                fontWeight: onStudioPage || pendingNav === "console" ? 600 : 500,
              }}
              aria-current={onStudioPage ? "page" : undefined}
            >
              <IconStudio size={22} color={onStudioPage || pendingNav === "console" ? NAV_LIME : C.textFaint} />
              Console
            </button>
            <button
              type="button"
              data-tour-nav="library"
              onClick={() => go("library", "/app?tab=library")}
              style={{
                ...bottomItem,
                color: visual === "library" ? NAV_LIME : C.textFaint,
                fontWeight: visual === "library" ? 600 : 500,
              }}
              aria-current={visual === "library" ? "page" : undefined}
            >
              <IconLibrary size={22} color={visual === "library" ? NAV_LIME : C.textFaint} />
              Library
            </button>
          </>
        ) : (
          <>
            {([
              { key: "home" as AppNavKey, label: "Home", href: "/app", Icon: IconHome },
              { key: "library" as AppNavKey, label: "Library", href: "/app?tab=library", Icon: IconLibrary },
            ]).map(({ key, label, href, Icon }) => {
              const isActive = visual === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-tour-nav={key}
                  onClick={() => go(key, href)}
                  style={{ ...bottomItem, color: isActive ? NAV_LIME : C.textFaint, fontWeight: isActive ? 600 : 500, opacity: pendingNav && pendingNav !== key ? 0.7 : 1 }}
                  aria-current={isActive ? "page" : undefined}
                >
                  <Icon size={22} color={isActive ? NAV_LIME : C.textFaint} />
                  {label}
                </button>
              );
            })}
            <div className="ap-nav-fab-slot">
              <button
                type="button"
                className="ap-nav-fab"
                aria-label="Start a song"
                title="Start a song"
                data-tour-nav="studio"
                onClick={() => go("studio", "/app/studio")}
              >
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            </div>
            {([
              { key: "studio" as AppNavKey, label: "Booth", href: "/app/studio", Icon: IconBooth },
              { key: "profile" as AppNavKey, label: "Profile", href: "/app?tab=profile", Icon: IconProfile },
            ]).map(({ key, label, href, Icon }) => {
              const isActive = visual === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => go(key, href)}
                  style={{ ...bottomItem, color: isActive ? NAV_LIME : C.textFaint, fontWeight: isActive ? 600 : 500, opacity: pendingNav && pendingNav !== key ? 0.7 : 1 }}
                  aria-current={isActive ? "page" : undefined}
                >
                  <Icon size={22} color={isActive ? NAV_LIME : C.textFaint} />
                  {label}
                </button>
              );
            })}
          </>
        )}
      </nav>
    </div>
  );
}
