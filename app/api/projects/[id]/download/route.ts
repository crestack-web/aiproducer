import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { assertCommercialDownloadAccess } from "@/lib/entitlements";
import { createServiceClient } from "@/lib/supabase/service";
import { isStoragePath, resolveAudioUrl, downloadStorageObject, uploadBuffer } from "@/lib/storage";
import { recordSongDownloadForBeatUnlock } from "@/lib/music-generation/beat-quota";
import { wavBufferToMp3 } from "@/lib/ap-engine/render/export-wav-mp3";
import { getCreditWallet } from "@/lib/credits/wallet";
import { SONG_PATH_CREDITS } from "@/lib/credits/catalog";

type Ctx = { params: Promise<{ id: string }> };

type AudioMeta = {
  master_mp3_path?: string;
  mix_storage_path?: string;
  master_storage_path?: string;
};

function safeFilename(title: string, kind: string, format: string, version?: number | null) {
  const base = (title || "studio-song")
    .replace(/[^a-z0-9-_]+/gi, "-")
    .replace(/-+/g, "-")
    .slice(0, 48)
    .toLowerCase();
  const ver = version ? `-v${version}` : "";
  return `${base}-${kind}${ver}.${format}`;
}

export async function GET(req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await assertCommercialDownloadAccess(user.id, projectId, {
    email: user.email,
  });
  if (!access.ok) {
    let creditBalance: number | null = null;
    try {
      creditBalance = (await getCreditWallet(user.id)).balance;
    } catch {
      /* ignore */
    }
    return NextResponse.json(
      {
        error: access.message || "Payment required for commercial download",
        code: "PAYMENT_REQUIRED",
        reason: access.reason,
        creditBalance,
        songPathCredits: SONG_PATH_CREDITS,
        canUnlockWithCredits: creditBalance != null && creditBalance >= SONG_PATH_CREDITS,
      },
      { status: 402 }
    );
  }

  const service = createServiceClient();
  const supabase = service;

  const url = new URL(req.url);
  const kind = (url.searchParams.get("kind") || "master") as "master" | "mix" | "preview_mix";
  const format = (url.searchParams.get("format") || "wav").toLowerCase() as "wav" | "mp3";
  const wantRedirect = url.searchParams.get("redirect") === "1";
  const wantProxy = url.searchParams.get("proxy") === "1" || url.searchParams.get("dl") === "1";
  const jobIdParam = (url.searchParams.get("jobId") || url.searchParams.get("job_id") || "").trim();
  const versionParam = url.searchParams.get("version");

  const { data: project } = await supabase
    .from("projects")
    .select("id, title, status, user_id, metadata")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Access is decided by assertCommercialDownloadAccess above (unlock / credits / comp).

  const kindFilter =
    kind === "mix" ? ["mix", "preview_mix"] : kind === "preview_mix" ? ["preview_mix"] : ["master"];

  const { data: version } = await service
    .from("audio_versions")
    .select("*")
    .eq("project_id", projectId)
    .in("kind", kindFilter)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  let audioPath: string | null = version?.audio_path ?? null;
  let source = version ? `audio_versions.${version.kind}.v${version.version}` : "none";
  let meta: AudioMeta = (version?.metadata as AudioMeta) || {};

  const { data: song } = await service
    .from("songs")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (song?.metadata && typeof song.metadata === "object") {
    meta = { ...meta, ...(song.metadata as AudioMeta) };
  }

  // kind=mix/preview_mix must serve the mix, never silently substitute the
  // master (songs/job fallbacks below are master paths). Prefer the stored
  // mix path from metadata when no mix version row exists.
  if (kind !== "master" && (!audioPath || audioPath.startsWith("mock://"))) {
    if (meta.mix_storage_path && isStoragePath(meta.mix_storage_path)) {
      audioPath = meta.mix_storage_path;
      source = "metadata.mix_storage_path";
    }
  }

  if (
    kind === "master" &&
    (!audioPath || audioPath.startsWith("mock://")) &&
    song?.audio_path
  ) {
    if (!String(song.audio_path).startsWith("mock://")) {
      audioPath = song.audio_path;
      source = "songs";
    }
  }

  // Prefer explicit job master (Library version row) or latest complete job
  if (
    kind === "master" &&
    (jobIdParam || !audioPath || audioPath.startsWith("mock://") || versionParam)
  ) {
    let jobsQuery = service
      .from("jobs")
      .select("id, output_data, status, completed_at, created_at")
      .eq("project_id", projectId)
      .eq("type", "PRODUCE_SONG")
      .in("status", ["complete", "completed"])
      .order("created_at", { ascending: true });
    if (jobIdParam) {
      jobsQuery = service
        .from("jobs")
        .select("id, output_data, status, completed_at, created_at")
        .eq("project_id", projectId)
        .eq("id", jobIdParam)
        .eq("type", "PRODUCE_SONG");
    }
    const { data: jobs } = await jobsQuery;
    const completeJobs = (jobs || []).filter(
      (j) => j.status === "complete" || j.status === "completed" || jobIdParam
    );
    let done = completeJobs[completeJobs.length - 1];
    if (versionParam) {
      const v = Math.max(1, parseInt(String(versionParam), 10) || 0);
      if (v >= 1 && v <= completeJobs.length) done = completeJobs[v - 1];
    }
    if (jobIdParam) {
      done = (jobs || []).find((j) => String(j.id) === jobIdParam) || done;
    }
    const od = (done?.output_data || {}) as AudioMeta & {
      master_storage_path?: string;
      master_path?: string;
      masterPath?: string;
    };
    const jobPath =
      (od.master_storage_path && isStoragePath(od.master_storage_path) && od.master_storage_path) ||
      (od.master_path && isStoragePath(od.master_path) && od.master_path) ||
      (od.masterPath && isStoragePath(String(od.masterPath)) && String(od.masterPath)) ||
      null;
    if (jobPath) {
      audioPath = jobPath;
      source = jobIdParam ? `job:${jobIdParam}` : `job_output_v${versionParam || completeJobs.length}`;
      meta = { ...meta, ...od };
    }
  }

  // Prefer stored MP3; otherwise convert master WAV → MP3 on the fly (ffmpeg) so Download MP3 works
  let onDemandMp3: Buffer | null = null;
  if (format === "mp3") {
    // Stored MP3 is the master encode; only serve it for kind=master.
    // kind=mix transcodes from the mix WAV below instead.
    const mp3Path = kind === "master" ? meta.master_mp3_path : undefined;
    if (mp3Path && isStoragePath(mp3Path) && !mp3Path.startsWith("mock://")) {
      const signed = await resolveAudioUrl(mp3Path, 60);
      if (signed) {
        audioPath = mp3Path;
        source = `${source}+mp3`;
      }
    } else if (audioPath && audioPath.toLowerCase().endsWith(".mp3")) {
      // already mp3 path
    } else if (audioPath && isStoragePath(audioPath)) {
      const candidate = audioPath.replace(/\.wav$/i, ".mp3");
      if (candidate !== audioPath) {
        const signed = await resolveAudioUrl(candidate, 60);
        if (signed) {
          audioPath = candidate;
          source = `${source}+mp3_sibling`;
        }
      }
      // Still no MP3 object — encode from WAV master
      if (!audioPath.toLowerCase().endsWith(".mp3") && audioPath.toLowerCase().endsWith(".wav")) {
        try {
          const wavBuf = await downloadStorageObject(audioPath);
          onDemandMp3 = await wavBufferToMp3(wavBuf);
          if (onDemandMp3?.length) {
            source = `${source}+mp3_transcode`;
            // Cache next to master so subsequent downloads hit R2
            const cachePath = audioPath.replace(/\.wav$/i, ".mp3");
            if (cachePath !== audioPath) {
              void uploadBuffer(cachePath, onDemandMp3, "audio/mpeg").catch((e) =>
                console.warn("[download] mp3 cache upload failed", e)
              );
            }
          } else {
            return NextResponse.json(
              {
                error:
                  "MP3 encode failed on the server (ffmpeg). Download WAV instead, or try again shortly.",
                available: ["wav"],
                source,
              },
              { status: 503 }
            );
          }
        } catch (e) {
          console.error("[download] mp3 transcode failed", e);
          return NextResponse.json(
            {
              error: "Could not build MP3 from master. Download WAV instead.",
              available: ["wav"],
              source,
              message: e instanceof Error ? e.message : String(e),
            },
            { status: 502 }
          );
        }
      }
    }
  }

  if ((!audioPath || audioPath.startsWith("mock://")) && !onDemandMp3) {
    return NextResponse.json(
      {
        error: "No mastered audio yet. Finish recording, then produce the song.",
        project_status: project.status,
        source: "none",
      },
      { status: 404 }
    );
  }

  // Successful path to a real master/mix — grant free-tier beat unlock once per project
  try {
    await recordSongDownloadForBeatUnlock(user.id, projectId);
  } catch (e) {
    console.warn("[download] beat unlock record failed", e);
  }

  const ext =
    format === "mp3" || onDemandMp3 || (audioPath && audioPath.toLowerCase().endsWith(".mp3"))
      ? "mp3"
      : "wav";
  const filename = safeFilename(project.title || "studio-song", kind, ext, version?.version);

  // On-demand MP3: stream from our origin (never send the user to a missing R2 object)
  if (onDemandMp3?.length) {
    const headers = new Headers();
    headers.set("Content-Type", "audio/mpeg");
    headers.set("Content-Disposition", `attachment; filename="${filename}"`);
    headers.set("Cache-Control", "private, no-store");
    headers.set("Content-Length", String(onDemandMp3.length));
    headers.set("X-AP-Download-Source", source);
    return new NextResponse(new Uint8Array(onDemandMp3), { status: 200, headers });
  }

  const downloadUrl = await resolveAudioUrl(audioPath!, 3600);
  if (!downloadUrl) {
    return NextResponse.json(
      {
        error: "Audio is not downloadable yet (missing storage object).",
        path: isStoragePath(audioPath!) ? audioPath : undefined,
        source,
      },
      { status: 404 }
    );
  }

  if (wantRedirect) {
    const res = NextResponse.redirect(downloadUrl, 302);
    res.headers.set("Content-Disposition", `attachment; filename="${filename}"`);
    return res;
  }

  // Stream through our origin so the browser gets correct Content-Type + attachment
  // (opening the raw R2 signed URL often fails CORS or shows binary as text).
  if (wantProxy) {
    try {
      const upstream = await fetch(downloadUrl);
      if (!upstream.ok || !upstream.body) {
        return NextResponse.json(
          { error: "Could not fetch master from Cloudflare R2 storage", status: upstream.status },
          { status: 502 }
        );
      }
      const contentType = ext === "mp3" ? "audio/mpeg" : "audio/wav";
      const headers = new Headers();
      headers.set("Content-Type", contentType);
      headers.set("Content-Disposition", `attachment; filename="${filename}"`);
      headers.set("Cache-Control", "private, no-store");
      const len = upstream.headers.get("content-length");
      if (len) headers.set("Content-Length", len);
      return new NextResponse(upstream.body, { status: 200, headers });
    } catch (e) {
      console.error("[download] proxy failed", e);
      return NextResponse.json(
        {
          error: "Proxy download from storage failed",
          message: e instanceof Error ? e.message : String(e),
        },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({
    download_url: downloadUrl,
    filename,
    kind: version?.kind || kind,
    format: ext,
    version: version?.version || song?.version || null,
    source,
    expires_in: 3600,
    project_status: project.status,
    available_formats: ["wav", "mp3"],
  });
}
