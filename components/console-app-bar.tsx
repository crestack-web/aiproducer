"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArtistAvatar, stableAvatarSeed } from "@/components/artist-avatar";
import {
  HeaderIconButton,
  IconBell,
  IconInvitePerson,
  InviteFriendsSheet,
  NotificationsPanel,
} from "@/components/invite-notifications";
import { STUDIO_LOGO_URL } from "@/lib/brand";
import { createClient } from "@/lib/supabase/client";
import { useTheme } from "@/lib/theme";

/** Page chrome stays in the Console flex stack, never above its transport. */
export function ConsoleAppBar() {
  const { colors: C } = useTheme();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [identity, setIdentity] = useState({ name: "Artist", seed: "artist" });

  useEffect(() => {
    let cancelled = false;
    void createClient().auth.getUser().then(({ data }) => {
      if (cancelled || !data.user) return;
      const user = data.user;
      const name = String(user.user_metadata?.display_name || user.user_metadata?.full_name || user.email?.split("@")[0] || "Artist");
      setIdentity({ name, seed: stableAvatarSeed({ userId: user.id, email: user.email, name }) });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  return (
    <>
      <header role="banner" aria-label="App bar" style={{
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
        flexShrink: 0, minHeight: 52, padding: "8px 14px",
        paddingTop: "calc(8px + env(safe-area-inset-top, 0px))",
        boxSizing: "border-box", borderBottom: `1px solid ${C.border}`,
        background: C.bgDeep, color: C.text,
      }}>
        <Link href="/app" aria-label="Home" title="Home" style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, textDecoration: "none", color: C.text }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={STUDIO_LOGO_URL} alt="" width={24} height={24} style={{ borderRadius: 6, objectFit: "cover", flexShrink: 0 }} />
          <span style={{ fontSize: 18, fontWeight: 700 }}>Console</span>
        </Link>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <HeaderIconButton label="Invite friends" onClick={() => { setNotifOpen(false); setInviteOpen(true); }} colors={C}>
            <IconInvitePerson size={17} color={C.text} />
          </HeaderIconButton>
          <HeaderIconButton label="Notifications" onClick={() => { setInviteOpen(false); setNotifOpen(true); }} colors={C}>
            <IconBell size={17} color={C.text} />
          </HeaderIconButton>
          <Link href="/app?tab=profile" aria-label="Profile" title="Profile" style={{ display: "grid", placeItems: "center", width: 32, height: 32, borderRadius: "50%", overflow: "hidden", flexShrink: 0 }}>
            <ArtistAvatar seed={identity.seed} size={32} />
          </Link>
        </div>
      </header>
      <NotificationsPanel open={notifOpen} onClose={() => setNotifOpen(false)} onInvite={() => { setNotifOpen(false); setInviteOpen(true); }} colors={C} zIndex={2147482800} />
      <InviteFriendsSheet open={inviteOpen} onClose={() => setInviteOpen(false)} userName={identity.name} handle={identity.name.toLowerCase().replace(/\s+/g, "")} avatarSeed={identity.seed} colors={C} zIndex={2147482801} />
    </>
  );
}
