import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import {
  getAppOrigin,
  sendResendEmail,
  welcomeEmailHtml,
} from "@/lib/email/resend";
import { authRateLimit, rateLimitedResponse } from "@/lib/rate-limit";

const Body = z.object({
  email: z.string().email().max(320).optional(),
  name: z.string().max(120).optional(),
});

/** Bump when welcome copy/design changes — returned in API so we can verify deploys */
const WELCOME_TEMPLATE_VERSION = "mission-v2-brass";

/**
 * POST /api/auth/send-welcome
 * Branded welcome via Resend, to the signed-in user's own email only.
 * Previously unauthenticated with body.email winning — anyone could send
 * branded mail (with a chosen name) to arbitrary addresses. No client
 * caller exists; admin test sends go through /api/admin/test-email.
 */
export async function POST(req: Request) {
  let json: unknown = {};
  try {
    json = await req.json();
  } catch {
    /* empty ok */
  }

  const parsed = Body.safeParse(json ?? {});
  const name = parsed.success ? parsed.data.name : undefined;
  const bodyEmail = parsed.success ? parsed.data.email?.trim().toLowerCase() : undefined;

  let email: string | undefined;
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    if (data.user?.email) email = data.user.email.trim().toLowerCase();
  } catch {
    /* */
  }

  if (!email) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (bodyEmail && bodyEmail !== email) {
    return NextResponse.json(
      { error: "Welcome email can only be sent to your own address" },
      { status: 403 }
    );
  }

  const limit = authRateLimit(req, "send-welcome", email, {
    ipLimit: 10,
    emailLimit: 3,
  });
  if (limit.limited) return rateLimitedResponse(limit.retryAfterSec);

  const origin = getAppOrigin(req);
  const mail = welcomeEmailHtml({ name, appUrl: origin });
  const sent = await sendResendEmail({
    to: email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
  });

  if (sent.error) {
    console.error("[send-welcome]", sent.error);
    return NextResponse.json({ error: "Could not send welcome email" }, { status: 502 });
  }

  return NextResponse.json({
    ok: true,
    id: sent.id,
    template: WELCOME_TEMPLATE_VERSION,
    to: email,
  });
}
