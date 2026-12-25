/**
 * AP file storage — Cloudflare R2 (S3-compatible API).
 * Supabase holds Postgres/Auth/RLS only; audio bytes live in R2.
 *
 * Env (server-only, never NEXT_PUBLIC_*):
 *   R2_ACCOUNT_ID
 *   R2_ACCESS_KEY_ID
 *   R2_SECRET_ACCESS_KEY
 *   R2_BUCKET_NAME
 *   R2_ENDPOINT  — e.g. https://<accountid>.r2.cloudflarestorage.com
 */

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  HeadObjectCommand,
  PutBucketCorsCommand,
  GetBucketCorsCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function requireEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    throw new Error(`Missing required storage env: ${name}`);
  }
  return v;
}

/** R2 / S3 bucket name (private). */
export function getStorageBucket(): string {
  return requireEnv("R2_BUCKET_NAME");
}

function getEndpoint(): string {
  const explicit = process.env.R2_ENDPOINT?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  if (accountId) return `https://${accountId}.r2.cloudflarestorage.com`;
  throw new Error("Missing required storage env: R2_ENDPOINT or R2_ACCOUNT_ID");
}

let _client: S3Client | null = null;

function getR2Client(): S3Client {
  if (_client) return _client;
  _client = new S3Client({
    region: "auto",
    endpoint: getEndpoint(),
    credentials: {
      accessKeyId: requireEnv("R2_ACCESS_KEY_ID"),
      secretAccessKey: requireEnv("R2_SECRET_ACCESS_KEY"),
    },
    forcePathStyle: false,
    // Prevent AWS SDK v3 from signing flexible checksum headers that browsers
    // do not send on presigned PUT (common cause of 403 on R2 uploads).
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return _client;
}

export function beatPath(userId: string, projectId: string, filename = "beat.wav") {
  return `users/${userId}/projects/${projectId}/beats/${filename}`;
}

export function recordingPath(
  userId: string,
  projectId: string,
  taskId: string,
  takeNumber: number,
  ext = "webm"
) {
  return `users/${userId}/projects/${projectId}/recordings/${taskId}/take-${takeNumber}.${ext}`;
}

export function isStoragePath(path: string | null | undefined): boolean {
  if (!path) return false;
  if (path.startsWith("http://") || path.startsWith("https://")) return false;
  if (path.startsWith("mock://")) return false;
  return true;
}

export function songMasterPath(userId: string, projectId: string, version: number) {
  return `users/${userId}/projects/${projectId}/masters/master_v${version}.wav`;
}

export function productionMixPath(userId: string, projectId: string, jobId: string, ext = "wav") {
  return `users/${userId}/projects/${projectId}/production/${jobId}/mix.${ext}`;
}

export function productionMasterPath(userId: string, projectId: string, jobId: string, ext = "wav") {
  return `users/${userId}/projects/${projectId}/production/${jobId}/master.${ext}`;
}

export function samplePath(userId: string, projectId: string, sampleId: string, ext = "wav") {
  return `users/${userId}/projects/${projectId}/samples/${sampleId}.${ext}`;
}

export function customBeatPath(userId: string, projectId: string, ext = "wav") {
  return `users/${userId}/projects/${projectId}/beats/custom.${ext}`;
}

async function toUint8Array(body: unknown): Promise<Uint8Array> {
  if (body == null) {
    throw new Error("uploadBuffer: empty body (null/undefined)");
  }
  if (body instanceof Uint8Array) return body;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) {
    const v = body as ArrayBufferView;
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return new Uint8Array(await body.arrayBuffer());
  }
  throw new Error(
    `uploadBuffer: unsupported body type ${typeof body}` +
      (typeof body === "object" && body
        ? ` (${Object.prototype.toString.call(body)})`
        : "")
  );
}

export async function uploadBuffer(
  path: string,
  body: unknown,
  contentType: string
): Promise<string> {
  const client = getR2Client();
  const bytes = await toUint8Array(body);
  await client.send(
    new PutObjectCommand({
      Bucket: getStorageBucket(),
      Key: path,
      Body: bytes,
      ContentType: contentType || "application/octet-stream",
    })
  );
  return path;
}

export async function createSignedDownloadUrl(path: string, expiresIn = 3600): Promise<string> {
  const client = getR2Client();
  const cmd = new GetObjectCommand({
    Bucket: getStorageBucket(),
    Key: path,
  });
  return getSignedUrl(client, cmd, { expiresIn });
}

export async function resolveAudioUrl(
  path: string | null | undefined,
  expiresIn = 3600
): Promise<string | null> {
  if (!path) return null;
  if (path.startsWith("mock://")) return null;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  try {
    return await createSignedDownloadUrl(path, expiresIn);
  } catch {
    return null;
  }
}


/** Hard caps for browser signed uploads (bytes). Env-overridable per deploy. */
function capBytes(envName: string, fallbackMb: number): number {
  const n = Math.floor(Number(process.env[envName]));
  return Number.isFinite(n) && n > 0 ? n : fallbackMb * 1024 * 1024;
}
export const MAX_BEAT_UPLOAD_BYTES = capBytes("AP_MAX_BEAT_UPLOAD_BYTES", 200);
export const MAX_SAMPLE_UPLOAD_BYTES = capBytes("AP_MAX_SAMPLE_UPLOAD_BYTES", 100);
export const MAX_RECORDING_UPLOAD_BYTES = capBytes("AP_MAX_RECORDING_UPLOAD_BYTES", 200);
/** Client-reported durations/placements are clamped to 30 minutes. */
export const MAX_AUDIO_DURATION_MS = 30 * 60 * 1000;

export function clampDurationMs(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(MAX_AUDIO_DURATION_MS, Math.round(n));
}

/** Placement/offset clamp: 0..30min, so a forged value can't size huge mix buffers. */
export function clampPlacementMs(v: unknown, fallback = 0): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return Math.min(MAX_AUDIO_DURATION_MS, Math.max(0, Math.round(fallback)));
  return Math.min(MAX_AUDIO_DURATION_MS, Math.max(0, Math.round(n)));
}

/**
 * Parse a client-declared upload size. Returns null when absent/invalid so
 * callers can stay compatible with clients that don't declare a size yet
 * (completion HEAD-verification is then the enforcement point).
 */
export function parseDeclaredUploadSize(v: unknown): number | null {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function isAudioContentType(v: unknown): boolean {
  return typeof v === "string" && /^audio\//i.test(v.trim());
}

export async function createSignedUploadUrl(
  path: string,
  opts?: { upsert?: boolean; contentType?: string; contentLength?: number; expiresIn?: number }
): Promise<{ signedUrl: string; token: string | undefined; path: string; contentType?: string }> {
  void opts?.upsert; // R2 PutObject is effectively upsert by key
  const contentType = opts?.contentType?.trim() || undefined;
  const contentLength =
    opts?.contentLength != null && Number.isFinite(opts.contentLength) && opts.contentLength > 0
      ? Math.floor(opts.contentLength)
      : undefined;
  const client = getR2Client();
  const cmd = new PutObjectCommand({
    Bucket: getStorageBucket(),
    Key: path,
    // Must match the Content-Type header the browser sends on PUT
    ...(contentType ? { ContentType: contentType } : {}),
    // When the client declares its exact size, bind it into the signature:
    // the browser's fetch PUT of a File/Blob sends that exact Content-Length,
    // and R2 rejects any other length — so the URL can't be reused to upload
    // a larger object. Undeclared sizes are caught by HEAD-verification on
    // completion (verifyUploadedObject).
    ...(contentLength ? { ContentLength: contentLength } : {}),
  });
  const signedUrl = await getSignedUrl(client, cmd, {
    // Short-lived: an upload URL is used immediately after signing.
    expiresIn: opts?.expiresIn ?? 900,
    // Do not force browser to send AWS SDK checksum headers
    unhoistableHeaders: new Set([
      "x-amz-checksum-crc32",
      "x-amz-checksum-crc32c",
      "x-amz-checksum-sha1",
      "x-amz-checksum-sha256",
      "x-amz-sdk-checksum-algorithm",
      "x-amz-checksum-mode",
    ]),
  });
  return { signedUrl, token: undefined, path, contentType };
}

export async function headStorageObject(
  path: string
): Promise<{ size: number; contentType: string | null } | null> {
  try {
    const client = getR2Client();
    const res = await client.send(
      new HeadObjectCommand({ Bucket: getStorageBucket(), Key: path })
    );
    return {
      size: typeof res.ContentLength === "number" ? res.ContentLength : 0,
      contentType: res.ContentType || null,
    };
  } catch {
    return null;
  }
}

export type UploadVerification =
  | { ok: true; size: number; contentType: string | null }
  | { ok: false; status: number; error: string; code: string };

/**
 * Completion-time enforcement for signed uploads: the object must exist, be
 * non-empty, within the size cap, and carry an audio content type. Oversize
 * or non-audio objects are deleted so they can't be registered later or
 * linger as storage cost. Returns the ACTUAL size — never trust the
 * client-reported size/duration.
 */
export async function verifyUploadedObject(
  path: string,
  opts: { maxBytes: number; label: string }
): Promise<UploadVerification> {
  const head = await headStorageObject(path);
  if (!head) {
    return {
      ok: false,
      status: 400,
      code: "STORAGE_OBJECT_MISSING",
      error: `File did not arrive in storage after upload. Retry the ${opts.label} upload.`,
    };
  }
  if (head.size <= 0) {
    await deleteStorageObject(path).catch(() => undefined);
    return {
      ok: false,
      status: 400,
      code: "STORAGE_OBJECT_EMPTY",
      error: `Uploaded ${opts.label} file is empty. Retry the upload.`,
    };
  }
  if (head.size > opts.maxBytes) {
    await deleteStorageObject(path).catch(() => undefined);
    return {
      ok: false,
      status: 413,
      code: "UPLOAD_TOO_LARGE",
      error: `${opts.label} file is too large (max ${Math.round(opts.maxBytes / (1024 * 1024))}MB).`,
    };
  }
  if (head.contentType && !isAudioContentType(head.contentType)) {
    await deleteStorageObject(path).catch(() => undefined);
    return {
      ok: false,
      status: 400,
      code: "UPLOAD_NOT_AUDIO",
      error: `Uploaded ${opts.label} file is not an audio file.`,
    };
  }
  return { ok: true, size: head.size, contentType: head.contentType };
}

export async function downloadStorageObject(path: string): Promise<Buffer> {
  const client = getR2Client();
  const res = await client.send(
    new GetObjectCommand({
      Bucket: getStorageBucket(),
      Key: path,
    })
  );
  if (!res.Body) {
    throw new Error("Storage download returned empty body");
  }
  const bytes = await res.Body.transformToByteArray();
  return Buffer.from(bytes);
}

export async function deleteStorageObject(path: string): Promise<void> {
  const client = getR2Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: getStorageBucket(),
      Key: path,
    })
  );
}

export async function listStorageObjects(
  prefix: string,
  opts?: { maxKeys?: number }
): Promise<string[]> {
  const client = getR2Client();
  const res = await client.send(
    new ListObjectsV2Command({
      Bucket: getStorageBucket(),
      Prefix: prefix,
      MaxKeys: opts?.maxKeys ?? 1000,
    })
  );
  return (res.Contents || []).map((o) => o.Key!).filter(Boolean);
}

export async function storageObjectExists(path: string): Promise<boolean> {
  try {
    const client = getR2Client();
    await client.send(
      new HeadObjectCommand({
        Bucket: getStorageBucket(),
        Key: path,
      })
    );
    return true;
  } catch {
    return false;
  }
}

export async function persistRemoteAudioToStorage(
  remoteUrl: string,
  storagePath: string,
  opts?: { minBytes?: number }
): Promise<{ path: string; bytes: number; contentType: string }> {
  const minBytes = opts?.minBytes ?? 500;
  const res = await fetch(remoteUrl);
  if (!res.ok) {
    throw new Error(`Failed to download provider audio: HTTP ${res.status}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < minBytes) {
    throw new Error(`Provider audio too small or empty (${buffer.length} bytes)`);
  }
  const contentType = res.headers.get("content-type") || "audio/wav";
  await uploadBuffer(storagePath, buffer, contentType);
  return { path: storagePath, bytes: buffer.length, contentType };
}


/** Origins allowed to PUT/GET audio against the private R2 bucket from the browser. */
export function r2BrowserCorsOrigins(): string[] {
  const fromEnv = (process.env.R2_CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const defaults = [
    "https://apstudio.site",
    "https://www.apstudio.site",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ];
  const app =
    process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, "") ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/$/, "");
  if (app && app.startsWith("http")) defaults.unshift(app);
  return Array.from(new Set([...defaults, ...fromEnv]));
}

/**
 * Apply browser CORS on the R2 bucket so presigned PUT (beat/vocal upload) works.
 * Requires R2 credentials. Safe to call repeatedly (replaces CORS rules).
 */
export async function applyR2BrowserCors(): Promise<{
  origins: string[];
  methods: string[];
}> {
  const client = getR2Client();
  const origins = r2BrowserCorsOrigins();
  const methods = ["GET", "PUT", "HEAD", "POST"];
  await client.send(
    new PutBucketCorsCommand({
      Bucket: getStorageBucket(),
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: origins,
            AllowedMethods: methods,
            /** Browsers send Content-Type + optional x-amz-* on presigned PUT */
            AllowedHeaders: ["*"],
            ExposeHeaders: ["ETag", "Content-Length", "Content-Type", "x-amz-request-id"],
            MaxAgeSeconds: 86400,
          },
        ],
      },
    })
  );
  return { origins, methods };
}

/** Read current CORS rules (for diagnostics). */
export async function getR2BrowserCors(): Promise<unknown> {
  const client = getR2Client();
  try {
    const res = await client.send(
      new GetBucketCorsCommand({ Bucket: getStorageBucket() })
    );
    return res.CORSRules ?? [];
  } catch (e) {
    return {
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Strict read for paid cache decisions: outages are NOT cache misses. */
export async function sharedStorageObjectExists(path: string): Promise<boolean> {
  try {
    const result = await getR2Client().send(new HeadObjectCommand({ Bucket: getStorageBucket(), Key: path }));
    if (!result.ContentLength || result.ContentLength <= 0) throw new Error("Empty shared example object");
    return true;
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
    throw error;
  }
}

/** Atomic, durable claim; prevents duplicate paid work across server instances. */
export async function claimSharedStorageObject(path: string): Promise<boolean> {
  try {
    await getR2Client().send(new PutObjectCommand({
      Bucket: getStorageBucket(), Key: path, Body: "claimed", ContentType: "text/plain", IfNoneMatch: "*",
    }));
    return true;
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 412 || status === 409) return false;
    throw error;
  }
}
