import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/auth";

/**
 * GET /api/music/health
 * ADMIN-ONLY diagnostic: key presence + ElevenLabs /v1/user + optional short
 * music probe. Query: ?probe=1 attempts a 4s instrumental (uses real
 * credits) — previously any authenticated free account could loop this and
 * burn provider spend, and the response leaked the key fingerprint.
 */
export async function GET(req: Request) {
  const admin = await requireAdmin();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const raw =
    process.env.ELEVENLABS_API_KEY?.trim() ||
    process.env.ELEVEN_API_KEY?.trim() ||
    process.env.XI_API_KEY?.trim() ||
    "";
  let key = raw;
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }

  const base = (process.env.ELEVENLABS_API_BASE || "https://api.elevenlabs.io").replace(/\/$/, "");
  const model =
    process.env.ELEVENLABS_MUSIC_MODEL?.trim() ||
    process.env.ELEVEN_MUSIC_MODEL?.trim() ||
    "music_v1";

  const out: Record<string, unknown> = {
    keyConfigured: key.length > 0,
    modelDefault: model,
    base,
    providerEnv: process.env.MUSIC_GENERATION_PROVIDER || "(auto)",
    note:
      "AP Studio subscription is separate from ElevenLabs. Music API must be enabled on the ElevenLabs account that owns this API key.",
  };

  if (!key) {
    out.userCheck = { ok: false, error: "No ELEVENLABS_API_KEY in this deployment env" };
    return NextResponse.json(out, { status: 200 });
  }

  try {
    const userRes = await fetch(`${base}/v1/user`, {
      headers: { "xi-api-key": key },
    });
    await userRes.text().catch(() => "");
    out.userCheck = {
      ok: userRes.ok,
      status: userRes.status,
    };
  } catch (e) {
    out.userCheck = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  const url = new URL(req.url);
  if (url.searchParams.get("probe") === "1") {
    try {
      const musicRes = await fetch(`${base}/v1/music?output_format=mp3_44100_128`, {
        method: "POST",
        headers: {
          "xi-api-key": key,
          "Content-Type": "application/json",
          Accept: "audio/mpeg, application/json",
        },
        body: JSON.stringify({
          prompt: "Short instrumental groove, drums and bass only, no vocals",
          music_length_ms: 4000,
          force_instrumental: true,
          model_id: model,
        }),
      });
      const ct = musicRes.headers.get("content-type") || "";
      let bodyPreview = "";
      if (!musicRes.ok || ct.includes("json")) {
        bodyPreview = (await musicRes.text()).slice(0, 300);
      } else {
        const buf = Buffer.from(await musicRes.arrayBuffer());
        bodyPreview = `audio bytes=${buf.length}`;
      }
      out.musicProbe = {
        ok: musicRes.ok,
        status: musicRes.status,
        contentType: ct,
        bodyPreview,
      };
    } catch (e) {
      out.musicProbe = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  return NextResponse.json(out);
}
