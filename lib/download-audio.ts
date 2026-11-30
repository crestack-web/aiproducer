/** fetch() that gives up after `ms` so a stalled request can never leave a button stuck. */
async function fetchWithTimeout(input: string, init: RequestInit = {}, ms = 60_000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(input, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException ? e.name === "AbortError" : (e as { name?: string })?.name === "AbortError";
}

/**
 * Force-download audio from the project download API (does not rely on navigating away).
 * Handles paywall errors and CORS-blocked signed URLs with a fallback.
 */
export async function forceDownloadFromApi(
  projectId: string,
  format: "wav" | "mp3",
  fallbackName?: string,
  opts?: { jobId?: string; version?: number }
): Promise<{ ok: true } | { ok: false; error: string; code?: string }> {
  try {
    const q = new URLSearchParams({ kind: "master", format, proxy: "1" });
    if (opts?.jobId) q.set("jobId", opts.jobId);
    else if (opts?.version != null) q.set("version", String(opts.version));
    // Prefer same-origin proxy (correct Content-Type + attachment) over raw R2 URL
    try {
      const proxyRes = await fetchWithTimeout(
        `/api/projects/${projectId}/download?${q.toString()}`,
        { credentials: "same-origin" },
        120_000
      );
      if (
        proxyRes.ok &&
        (proxyRes.headers.get("content-type") || "").includes("audio")
      ) {
        const blob = await proxyRes.blob();
        const objectUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objectUrl;
        a.download = fallbackName || `song.${format}`;
        a.rel = "noopener";
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 4_000);
        return { ok: true };
      }
      // Paywall JSON from proxy path
      if (proxyRes.status === 402) {
        const j = (await proxyRes.json().catch(() => ({}))) as {
          message?: string;
          error?: string;
          code?: string;
        };
        return {
          ok: false,
          code: "PAYWALL",
          error: j.message || j.error || "Unlock required to download.",
        };
      }
    } catch (e) {
      // Timed out or network error: fall through to the signed-URL path below
      if (isAbort(e)) console.warn("[download] proxy timed out, trying signed URL");
    }

    q.delete("proxy");
    const res = await fetchWithTimeout(
      `/api/projects/${projectId}/download?${q.toString()}`,
      { credentials: "same-origin" },
      30_000
    );
    const j = (await res.json().catch(() => ({}))) as {
      download_url?: string;
      filename?: string;
      error?: string;
      message?: string;
      code?: string;
      reason?: string;
      available?: string[];
    };

    if (
      res.status === 402 ||
      j.code === "PAYWALL" ||
      j.code === "PAYMENT_REQUIRED" ||
      j.reason === "payment_required"
    ) {
      return {
        ok: false,
        code: "PAYWALL",
        error:
          j.message ||
          j.error ||
          "Unlock this song (or a plan) to download the master.",
      };
    }

    if (!res.ok || !j.download_url) {
      return {
        ok: false,
        error: j.error || j.message || "Download not available yet.",
      };
    }

    const filename = j.filename || fallbackName || `song.${format}`;
    const downloadUrl = j.download_url;

    // Prefer same-origin blob save; signed storage URLs often fail CORS on fetch()
    try {
      const fileRes = await fetchWithTimeout(downloadUrl, {}, 120_000);
      if (fileRes.ok) {
        const blob = await fileRes.blob();
        const objectUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objectUrl;
        a.download = filename;
        a.rel = "noopener";
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 4_000);
        return { ok: true };
      }
    } catch {
      /* fall through */
    }

    // Fallback: open signed URL with download attribute / new tab
    try {
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = filename;
      a.rel = "noopener";
      a.target = "_blank";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return { ok: true };
    } catch {
      // Last resort: same-origin redirect endpoint (attachment)
      window.location.href = `/api/projects/${projectId}/download?kind=master&format=${format}&redirect=1`;
      return { ok: true };
    }
  } catch (e) {
    if (isAbort(e)) {
      return { ok: false, code: "TIMEOUT", error: "The download is taking too long. Please try again." };
    }
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Download failed",
    };
  }
}
