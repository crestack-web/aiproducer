import { NextResponse } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import { getAppOrigin, sendResendEmail, confirmationEmailHtml } from "@/lib/email/resend";
import { STUDIO_NAME } from "@/lib/brand";
import { authRateLimit } from "@/lib/rate-limit";
import { safeNextPath } from "@/lib/return-path";

const Body = z.object({
  email: z.string().email().max(320),
  next: z.string().max(2048).optional(),
});

/**
 * POST /api/auth/send-confirm
 * Resend the confirmation link — only for an EXISTING, still-unconfirmed
 * account. Previously this generated magic/invite links for any address
 * (creating accounts and emailing arbitrary people, unthrottled). The
 * response is always generic so it can't enumerate accounts; the only
 * caller (login "email not confirmed" path) ignores the body.
 */
export async function POST(req: Request) {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "Valid email required" }, { status: 400 });
  }
  const email = parsed.data.email.trim().toLowerCase();
  const generic = NextResponse.json({
    ok: true,
    message: "If that email needs confirmation, a link is on its way.",
  });

  const limit = authRateLimit(req, "send-confirm", email, {
    ipLimit: 10,
    emailLimit: 3,
  });
  if (limit.limited) return generic;

  const origin = getAppOrigin(req);
  const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent(safeNextPath(parsed.data.next))}`;

  try {
    const service = createServiceClient();

    const user = await findAuthUserByEmail(service, email);
    if (!user || user.email_confirmed_at) return generic;

    const link = await service.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo },
    });
    if (link.error) {
      console.error("[send-confirm] generateLink", link.error.message);
      return generic;
    }
    const actionLink =
      link.data?.properties?.action_link ||
      (link.data as { action_link?: string } | undefined)?.action_link;
    if (!actionLink) return generic;

    const sent = await sendResendEmail({
      to: email,
      subject: `Confirm your ${STUDIO_NAME} account`,
      html: confirmationEmailHtml({ confirmUrl: actionLink, email }),
      text: `Confirm your ${STUDIO_NAME} account: ${actionLink}`,
    });
    if (sent.error) console.error("[send-confirm] resend", sent.error);
    return generic;
  } catch (e) {
    console.error("[send-confirm]", e);
    return generic;
  }
}

type Service = ReturnType<typeof createServiceClient>;

/**
 * Locate an auth user by email. Tries the profiles table first (cheap, when
 * the drifted email column exists), then a bounded admin list scan. Returns
 * null when not found — callers must not distinguish that externally.
 */
async function findAuthUserByEmail(
  service: Service,
  email: string
): Promise<{ id: string; email_confirmed_at?: string | null } | null> {
  try {
    const { data: profile } = await service
      .from("profiles")
      .select("id")
      .eq("email", email)
      .maybeSingle();
    if (profile?.id) {
      const { data } = await service.auth.admin.getUserById(String(profile.id));
      if (data?.user?.email?.trim().toLowerCase() === email) return data.user;
    }
  } catch {
    /* profiles.email may not exist — fall through to list scan */
  }

  const perPage = 1000;
  for (let page = 1; page <= 5; page++) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage });
    if (error || !data?.users?.length) return null;
    const hit = data.users.find((u) => u.email?.trim().toLowerCase() === email);
    if (hit) return hit;
    if (data.users.length < perPage) return null;
  }
  return null;
}
