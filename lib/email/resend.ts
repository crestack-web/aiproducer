import { STUDIO_LOGO_URL, STUDIO_NAME } from "@/lib/brand";

const RESEND_API = "https://api.resend.com/emails";

/** Brand tokens aligned with Console / app aesthetic */
const BRAND = {
  bg: "#0B0B0D",
  card: "#151417",
  border: "rgba(231,169,97,0.22)",
  brass: "#E7A961",
  brassSoft: "#F0BC80",
  text: "#F5F0E8",
  muted: "#A39E96",
  faint: "#6F6A64",
  white: "#FFFFFF",
};

export function getResendFrom(): string {
  return (
    process.env.RESEND_FROM_EMAIL?.trim() ||
    process.env.EMAIL_FROM?.trim() ||
    "AP Studio <onboarding@resend.dev>"
  );
}

export function getAppOrigin(req?: Request): string {
  const fromEnv =
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (fromEnv && /^https?:\/\//i.test(fromEnv)) {
    return fromEnv.replace(/\/$/, "");
  }
  // Never build email links from forwarded-host/host headers in production:
  // an attacker who can set those headers gets confirmation/reset CTAs
  // pointing at their host. Set NEXT_PUBLIC_APP_URL in prod; the canonical
  // domain is the fallback. Header-derived origins are dev-only, and only
  // for localhost.
  if (process.env.NODE_ENV === "production") {
    return "https://apstudio.site";
  }
  if (req) {
    const host = req.headers.get("host");
    if (host && /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
      return `http://${host}`;
    }
  }
  return "http://localhost:3000";
}

type SendArgs = {
  to: string;
  subject: string;
  html: string;
  text?: string;
};

export async function sendResendEmail(args: SendArgs): Promise<{ id?: string; error?: string }> {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) {
    return { error: "RESEND_API_KEY is not configured" };
  }

  const res = await fetch(RESEND_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: getResendFrom(),
      to: [args.to],
      subject: args.subject,
      html: args.html,
      text: args.text,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) {
    return { error: data.message || `Resend error ${res.status}` };
  }
  return { id: data.id };
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function esc(v: string): string {
  return v.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c] || c));
}

/**
 * Shared branded layout: dark studio card, left-aligned type, one brass accent.
 * Table-based with inline styles so it holds up in Gmail, Apple Mail and Outlook.
 */
export function shellEmail(
  title: string,
  bodyHtml: string,
  opts: { preheader?: string; eyebrow?: string; footerNote?: string } = {}
): string {
  const preheader = opts.preheader ? esc(opts.preheader) : "";
  const footerNote = opts.footerNote ?? `You’re receiving this because you have an ${STUDIO_NAME} account.`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <meta name="color-scheme" content="dark light"/>
  <meta name="supported-color-schemes" content="dark light"/>
  <title>${esc(title)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.bg};-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${preheader}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.bg};">
    <tr><td align="center" style="padding:32px 16px 40px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
        <tr>
          <td style="padding:0 4px 20px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td style="vertical-align:middle;"><img src="${STUDIO_LOGO_URL}" alt="" width="32" height="32" style="display:block;border-radius:9px;"/></td>
              <td style="vertical-align:middle;padding-left:10px;font-family:${FONT};font-size:15px;font-weight:700;color:${BRAND.text};letter-spacing:-0.01em;">${STUDIO_NAME}</td>
            </tr></table>
          </td>
        </tr>
        <tr>
          <td style="background:${BRAND.card};border:1px solid rgba(255,255,255,0.07);border-radius:20px;padding:36px 32px 32px;">
            ${opts.eyebrow ? `<div style="font-family:${FONT};font-size:12px;font-weight:600;color:${BRAND.brass};margin:0 0 10px;">${esc(opts.eyebrow)}</div>` : ""}
            <h1 style="margin:0 0 18px;font-family:${FONT};font-size:26px;line-height:1.25;font-weight:700;letter-spacing:-0.02em;color:${BRAND.text};">${esc(title)}</h1>
            <div style="font-family:${FONT};font-size:15px;line-height:1.65;color:${BRAND.muted};">
              ${bodyHtml}
            </div>
          </td>
        </tr>
        <tr>
          <td style="padding:22px 8px 0;font-family:${FONT};font-size:12px;line-height:1.6;color:${BRAND.faint};text-align:center;">
            ${footerNote}<br/>
            ${STUDIO_NAME} · Make music. With your voice.
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function p(text: string, extra = ""): string {
  return `<p style="margin:0 0 16px;color:${BRAND.muted};${extra}">${text}</p>`;
}

function emphasis(text: string): string {
  return `<p style="margin:0 0 16px;color:${BRAND.text};font-size:16px;font-weight:600;line-height:1.55;">${text}</p>`;
}

function quote(text: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 22px;"><tr>
    <td style="background:rgba(231,169,97,0.07);border:1px solid rgba(231,169,97,0.18);border-radius:14px;padding:18px 20px;font-family:${FONT};font-size:16px;line-height:1.55;color:${BRAND.text};">${text}</td>
  </tr></table>`;
}

/** Bulletproof pill button (solid colour so Outlook renders it too). */
function cta(href: string, label: string, align: "left" | "center" = "left"): string {
  const safe = href.replace(/"/g, "&quot;");
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="margin:26px 0 6px;"><tr>
    <td bgcolor="${BRAND.brass}" style="border-radius:12px;background:${BRAND.brass};">
      <a href="${safe}" style="display:inline-block;padding:14px 26px;font-family:${FONT};font-size:15px;font-weight:700;color:#1A1208;text-decoration:none;border-radius:12px;">${label}</a>
    </td>
  </tr></table><div style="clear:both;"></div>`;
}

function divider(): string {
  return `<div style="height:1px;background:rgba(255,255,255,0.07);margin:26px 0 20px;line-height:1px;font-size:0;">&nbsp;</div>`;
}

/** Plain fallback link for clients that block buttons. */
function linkFallback(href: string): string {
  const safe = href.replace(/"/g, "&quot;");
  return `${divider()}<p style="margin:0 0 6px;font-size:12px;color:${BRAND.faint};">Button not working? Paste this link into your browser:</p>
  <p style="margin:0;font-size:12px;line-height:1.5;word-break:break-all;"><a href="${safe}" style="color:${BRAND.brass};text-decoration:none;">${safe}</a></p>`;
}

/** Numbered step rows. */
function steps(items: string[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 8px;">
    ${items
      .map(
        (t, i) => `<tr>
      <td width="34" style="vertical-align:top;padding:0 0 12px;">
        <div style="width:24px;height:24px;line-height:24px;border-radius:999px;background:rgba(231,169,97,0.14);color:${BRAND.brass};font-family:${FONT};font-size:12px;font-weight:700;text-align:center;">${i + 1}</div>
      </td>
      <td style="vertical-align:top;padding:2px 0 12px;font-family:${FONT};font-size:15px;line-height:1.5;color:${BRAND.text};">${t}</td>
    </tr>`
      )
      .join("")}
  </table>`;
}

export function welcomeEmailHtml(opts: {
  name?: string;
  appUrl: string;
}): { subject: string; html: string; text: string } {
  const subject = `Welcome to APstudio — you're part of the beginning`;
  const openUrl = `${opts.appUrl.replace(/\/$/, "")}/app`;
  const hi = opts.name?.trim() ? `Hi ${esc(opts.name.trim().split(/\s+/)[0])},` : "Hi,";

  const bring = ["You bring the voice.", "You bring the emotion.", "You bring the idea."]
    .map(
      (t) => `<tr><td style="padding:10px 14px;border-bottom:1px solid rgba(255,255,255,0.06);font-family:${FONT};font-size:15px;color:${BRAND.text};">
        <span style="color:${BRAND.brass};font-weight:700;">&#9679;</span>&nbsp;&nbsp;${t}</td></tr>`
    )
    .join("");

  const prompts = ["Record something", "Try something strange", "Make something beautiful", "Make something terrible", "Then make it again"]
    .map(
      (t) => `<span style="display:inline-block;margin:0 6px 8px 0;padding:7px 12px;border-radius:999px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);font-family:${FONT};font-size:13px;color:${BRAND.text};">${t}</span>`
    )
    .join("");

  const body = `
    ${p(hi, `color:${BRAND.text};`)}
    ${p("You didn’t just sign up for another music tool. You joined at the beginning of something we believe can become much bigger than a tool.")}
    ${p("APstudio was built around a simple idea:")}
    ${quote("What if artists could bring the music in their heads — and the voices in their phones — into the world without needing a studio, a producer, or a complicated setup?")}
    ${p("That idea is why we’re building APstudio. But the bigger idea is the movement around it: a new generation of artists who can experiment more, record more, finish more songs, and sound like themselves — wherever they are.")}
    ${emphasis("We’re building technology around the artist.")}
    ${p("We’re not trying to replace artists or turn music into a button.")}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 16px;border:1px solid rgba(255,255,255,0.07);border-radius:14px;border-collapse:separate;overflow:hidden;">
      ${bring}
      <tr><td style="padding:12px 14px;background:rgba(231,169,97,0.08);font-family:${FONT};font-size:15px;font-weight:700;color:${BRAND.brass};">AP helps you turn it into a record.</td></tr>
    </table>
    ${p("Because you joined early, you’re not using something that’s already finished. <strong style=\"color:" + BRAND.text + "\">You’re part of the beginning.</strong> We’ll learn from what you create, what you love, what feels wrong, what you wish existed, and what you think music should become.")}
    <div style="margin:4px 0 6px;">${prompts}</div>
    ${cta(openUrl, "Open APstudio")}
    ${divider()}
    <p style="margin:0;font-size:14px;color:${BRAND.text};">Let’s make something.</p>
    <p style="margin:4px 0 0;font-size:13px;color:${BRAND.faint};">The APstudio Team</p>
  `;

  const html = shellEmail("Welcome to APstudio", body, {
    preheader: "You’re part of the beginning. Here’s the idea behind APstudio.",
    eyebrow: "You’re in",
    footerNote: `You’re receiving this because you joined ${STUDIO_NAME}.`,
  });

  const text = `Welcome to APstudio.

${opts.name?.trim() ? `Hi ${opts.name.trim().split(/\s+/)[0]},` : "Hi,"}

You didn’t just sign up for another music tool. You joined at the beginning of something we believe can become much bigger than a tool.

APstudio was built around a simple idea:

"What if artists could bring the music in their heads — and the voices in their phones — into the world without needing a studio, a producer, or a complicated setup?"

That idea is why we’re building APstudio. But the bigger idea is the movement around it: a new generation of artists who can experiment more, record more, finish more songs, and sound like themselves — wherever they are.

We’re building technology around the artist. We’re not trying to replace artists or turn music into a button.

You bring the voice.
You bring the emotion.
You bring the idea.
AP helps you turn it into a record.

Because you joined early, you’re part of the beginning. We’ll learn from what you create, what you love, what feels wrong, what you wish existed, and what you think music should become.

Record something. Try something strange. Make something beautiful. Make something terrible. Then make it again.

Open APstudio: ${openUrl}

Let’s make something.
The APstudio Team`;

  return { subject, html, text };
}


export function confirmationEmailHtml(opts: {
  confirmUrl: string;
  email?: string;
}): string {
  const body = `
    ${p(`Welcome to ${STUDIO_NAME}. Confirm your email${opts.email ? ` (<span style="color:${BRAND.text};">${esc(opts.email)}</span>)` : ""} to unlock Studio.`)}
    ${steps(["Record with your real voice", "Let AP produce your song", "Download your finished track"])}
    ${cta(opts.confirmUrl, "Confirm email")}
    ${linkFallback(opts.confirmUrl)}
    <p style="margin:14px 0 0;font-size:12px;color:${BRAND.faint};">Didn’t sign up? You can safely ignore this email.</p>
  `;
  return shellEmail("Confirm your email", body, {
    preheader: `One tap to unlock ${STUDIO_NAME}.`,
    eyebrow: "Almost there",
    footerNote: `You’re receiving this because this address was used to sign up for ${STUDIO_NAME}.`,
  });
}

export function passwordResetEmailHtml(opts: {
  resetUrl: string;
}): { subject: string; html: string; text: string } {
  const subject = `Reset your ${STUDIO_NAME} password`;
  const html = shellEmail(
    "Reset your password",
    `${p("We received a request to reset your password. Use the button below to choose a new one. The link expires soon.")}
     ${cta(opts.resetUrl, "Choose new password")}
     ${linkFallback(opts.resetUrl)}
     <p style="margin:14px 0 0;font-size:12px;color:${BRAND.faint};">Didn’t ask for this? Ignore this email and your password won’t change.</p>`,
    { preheader: "Choose a new password for your account.", eyebrow: "Account security" }
  );
  const text = `Reset your ${STUDIO_NAME} password: ${opts.resetUrl}

If you didn’t ask for this, ignore this email. Your password won’t change.`;
  return { subject, html, text };
}


export function sessionInviteEmailHtml(opts: {
  inviterName: string;
  projectTitle: string;
  role: string;
  joinUrl: string;
  appUrl: string;
}): { subject: string; html: string; text: string } {
  const roleNice =
    opts.role === "producer" ? "Producer" : opts.role === "listener" ? "Listener" : "Artist";
  const roleWhat =
    opts.role === "producer"
      ? "edit the session, mix and invite others"
      : opts.role === "listener"
        ? "listen along and leave notes"
        : "record your parts and collaborate";
  const inviter = esc(opts.inviterName);
  const title = esc(opts.projectTitle);
  const initial = esc((opts.inviterName.trim()[0] || "A").toUpperCase());
  const subject = `${opts.inviterName} invited you to collaborate on “${opts.projectTitle}” — ${STUDIO_NAME}`;
  const body = `
    ${p(`<strong style="color:${BRAND.text}">${inviter}</strong> wants you in their session.`)}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 20px;border:1px solid rgba(255,255,255,0.08);border-radius:16px;border-collapse:separate;">
      <tr>
        <td width="60" style="padding:16px 0 16px 16px;vertical-align:middle;">
          <div style="width:44px;height:44px;line-height:44px;border-radius:12px;background:${BRAND.brass};color:#1A1208;font-family:${FONT};font-size:18px;font-weight:800;text-align:center;">${initial}</div>
        </td>
        <td style="padding:16px 12px;vertical-align:middle;font-family:${FONT};">
          <div style="font-size:16px;font-weight:700;color:${BRAND.text};line-height:1.3;">${title}</div>
          <div style="font-size:13px;color:${BRAND.muted};margin-top:2px;">Invited by ${inviter}</div>
        </td>
        <td align="right" style="padding:16px 16px 16px 0;vertical-align:middle;">
          <span style="display:inline-block;padding:5px 10px;border-radius:999px;background:rgba(231,169,97,0.14);color:${BRAND.brass};font-family:${FONT};font-size:12px;font-weight:700;">${roleNice}</span>
        </td>
      </tr>
    </table>
    ${p(`As ${roleNice.toLowerCase() === "artist" ? "an" : "a"} <strong style="color:${BRAND.text}">${roleNice}</strong>, you can ${roleWhat}.`)}
    ${steps(["Open the invite", "Sign in, or create a free account", "Land in the session and start working"])}
    ${cta(opts.joinUrl, "Join the session")}
    ${linkFallback(opts.joinUrl)}
  `;
  const html = shellEmail("You’re invited to collaborate", body, {
    preheader: `${opts.inviterName} invited you to “${opts.projectTitle}” as ${roleNice}.`,
    eyebrow: "AP Session invite",
    footerNote: `You’re receiving this because ${inviter} invited this address to an ${STUDIO_NAME} session.`,
  });
  const text = `${opts.inviterName} invited you to collaborate on “${opts.projectTitle}” on ${STUDIO_NAME} as ${roleNice}. As ${roleNice}, you can ${roleWhat}.

1. Open the invite
2. Sign in, or create a free account
3. Land in the session and start working

Join: ${opts.joinUrl}`;
  return { subject, html, text };
}
