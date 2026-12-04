/**
 * Minimal HTTP Range (RFC 9110 bytes=) helpers for audio streaming routes. Pure — no I/O.
 */

export type ByteRange = {
  /** First byte offset, inclusive. */
  start: number;
  /** Last byte offset, inclusive. */
  end: number;
};

/**
 * Parse a `Range: bytes=...` header against a known resource size.
 * Supports `bytes=start-end`, `bytes=start-` and suffix `bytes=-N`.
 * Multiple ranges: only the first is honoured (servers may ignore the rest).
 * Returns null when the header is missing, malformed, or unsatisfiable —
 * callers that received a Range header should answer 416 in that case.
 */
export function parseRange(header: string | null | undefined, size: number): ByteRange | null {
  if (!header || !Number.isFinite(size) || size <= 0) return null;
  const m = /^\s*bytes\s*=\s*(.+)$/i.exec(header);
  if (!m) return null;
  const first = (m[1] || "").split(",")[0]?.trim() || "";
  const r = /^(\d*)\s*-\s*(\d*)$/.exec(first);
  if (!r) return null;
  const a = r[1] || "";
  const b = r[2] || "";
  if (!a && !b) return null;

  if (!a) {
    // Suffix range: last N bytes
    const suffix = Number(b);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(a);
  const requestedEnd = b ? Number(b) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(requestedEnd)) return null;
  if (start >= size || requestedEnd < start) return null;
  return { start, end: Math.min(requestedEnd, size - 1) };
}

/** `Content-Range` value for a satisfied range. */
export function contentRangeHeader(range: ByteRange, size: number): string {
  return `bytes ${range.start}-${range.end}/${size}`;
}

/** `Content-Range` value for a 416 response. */
export function unsatisfiedRangeHeader(size: number): string {
  return `bytes */${size}`;
}
