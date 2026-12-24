/**
 * Minimal PCM WAV encode/decode (no external deps).
 * Used for timeline-aligned stem rendering before RoEx.
 */

export type PcmAudio = {
  samples: Float32Array;
  sampleRate: number;
  channels: number;
};

function readU32(view: DataView, offset: number) {
  return view.getUint32(offset, true);
}
function readU16(view: DataView, offset: number) {
  return view.getUint16(offset, true);
}

/** WAVE_FORMAT_EXTENSIBLE: the real codec (1 = PCM, 3 = float) lives in the SubFormat GUID. */
function resolveAudioFormat(
  view: DataView,
  body: number,
  chunkSize: number,
  byteLength: number,
  audioFormat: number
): number {
  if (audioFormat === 0xfffe && chunkSize >= 26 && body + 26 <= byteLength) {
    return readU16(view, body + 24);
  }
  return audioFormat;
}

export type WavHeaderInfo = {
  /** Resolved codec (extensible files report their SubFormat: 1 = PCM, 3 = float). */
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
};

/** Parse the RIFF/WAVE fmt + data chunk headers. Returns null when not a usable WAV. */
export function parseWavHeader(buffer: Buffer | Uint8Array): WavHeaderInfo | null {
  const u8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (u8.byteLength < 44) return null;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const riff = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  const wave = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]);
  if (riff !== "RIFF" || wave !== "WAVE") return null;

  let offset = 12;
  let hasFmt = false;
  let audioFormat = 1;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  while (offset + 8 <= u8.byteLength) {
    const id = String.fromCharCode(u8[offset], u8[offset + 1], u8[offset + 2], u8[offset + 3]);
    const size = readU32(view, offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      if (body + 16 > u8.byteLength) return null;
      audioFormat = resolveAudioFormat(view, body, size, u8.byteLength, readU16(view, body));
      channels = readU16(view, body + 2);
      sampleRate = readU32(view, body + 4);
      bitsPerSample = readU16(view, body + 14);
      hasFmt = true;
    } else if (id === "data") {
      if (!hasFmt) return null;
      return {
        audioFormat,
        channels,
        sampleRate,
        bitsPerSample,
        dataOffset: body,
        dataSize: Math.max(0, Math.min(size, u8.byteLength - body)),
      };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

/** Decode a PCM/float WAV keeping left and right (mono files give L=R). */
export function decodeWavStereo(buffer: Buffer | ArrayBuffer | Uint8Array): {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  channels: number;
} {
  const u8 = buffer instanceof Buffer ? new Uint8Array(buffer) : new Uint8Array(buffer);
  if (u8.byteLength < 44) throw new Error("WAV too small");
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let offset = 12;
  let sampleRate = 44100;
  let channels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= u8.byteLength) {
    const id = String.fromCharCode(u8[offset], u8[offset + 1], u8[offset + 2], u8[offset + 3]);
    const size = readU32(view, offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      audioFormat = resolveAudioFormat(view, body, size, u8.byteLength, readU16(view, body));
      channels = readU16(view, body + 2);
      sampleRate = readU32(view, body + 4);
      bitsPerSample = readU16(view, body + 14);
    } else if (id === "data") {
      dataOffset = body;
      dataSize = Math.min(size, u8.byteLength - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataOffset < 0) throw new Error("WAV missing data chunk");
  if (audioFormat !== 1 && audioFormat !== 3 && audioFormat !== 0xfffe) {
    // Unknown codec: fall back to the mono decoder's error handling.
    const m = decodeWav(buffer);
    return { left: m.samples, right: new Float32Array(m.samples), sampleRate: m.sampleRate, channels: 1 };
  }
  const bytes = bitsPerSample / 8;
  const isFloat = audioFormat === 3 || (audioFormat === 0xfffe && bitsPerSample === 32);
  const frameCount = Math.floor(dataSize / (channels * bytes));
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  const read = (o: number): number => {
    if (isFloat && bitsPerSample === 32) return view.getFloat32(o, true);
    if (bitsPerSample === 16) return view.getInt16(o, true) / 32768;
    if (bitsPerSample === 8) return ((u8[o] ?? 128) - 128) / 128;
    if (bitsPerSample === 24) {
      let v = u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16);
      if (v & 0x800000) v |= ~0xffffff;
      return v / 8388608;
    }
    if (bitsPerSample === 32) return view.getInt32(o, true) / 2147483648;
    throw new Error(`Unsupported bitsPerSample ${bitsPerSample}`);
  };
  for (let i = 0; i < frameCount; i++) {
    const base = dataOffset + i * channels * bytes;
    const l = read(base);
    left[i] = l;
    right[i] = channels > 1 ? read(base + bytes) : l;
  }
  return { left, right, sampleRate, channels };
}

/** Decode a standard PCM WAV buffer to mono Float32 samples (-1..1). */
export function decodeWav(buffer: Buffer | ArrayBuffer | Uint8Array): PcmAudio {
  const u8 = buffer instanceof Buffer ? new Uint8Array(buffer) : new Uint8Array(buffer);
  if (u8.byteLength < 44) throw new Error("WAV too small");
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const riff = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  const wave = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]);
  if (riff !== "RIFF" || wave !== "WAVE") {
    throw new Error("Not a RIFF/WAVE file — re-record or upload WAV for produce alignment");
  }

  let offset = 12;
  let sampleRate = 44100;
  let channels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= u8.byteLength) {
    const id = String.fromCharCode(u8[offset], u8[offset + 1], u8[offset + 2], u8[offset + 3]);
    const size = readU32(view, offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      // Extensible WAVs (e.g. ffmpeg pcm_s24le output) report their real codec in SubFormat.
      audioFormat = resolveAudioFormat(view, body, size, u8.byteLength, readU16(view, body));
      channels = readU16(view, body + 2);
      sampleRate = readU32(view, body + 4);
      bitsPerSample = readU16(view, body + 14);
    } else if (id === "data") {
      dataOffset = body;
      dataSize = Math.min(size, u8.byteLength - body);
      break;
    }
    offset = body + size + (size % 2);
  }

  if (dataOffset < 0) throw new Error("WAV missing data chunk");
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`Unsupported WAV format ${audioFormat} (need PCM or float)`);
  }

  const frameCount = Math.floor(dataSize / (channels * (bitsPerSample / 8)));
  const mono = new Float32Array(frameCount);

  if (audioFormat === 3 && bitsPerSample === 32) {
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        sum += view.getFloat32(dataOffset + (i * channels + c) * 4, true);
      }
      mono[i] = sum / channels;
    }
  } else if (bitsPerSample === 16) {
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        sum += view.getInt16(dataOffset + (i * channels + c) * 2, true) / 32768;
      }
      mono[i] = sum / channels;
    }
  } else if (bitsPerSample === 8) {
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        sum += (u8[dataOffset + i * channels + c] - 128) / 128;
      }
      mono[i] = sum / channels;
    }
  } else if (bitsPerSample === 24) {
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        const o = dataOffset + (i * channels + c) * 3;
        let v = u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16);
        if (v & 0x800000) v |= ~0xffffff;
        sum += v / 8388608;
      }
      mono[i] = sum / channels;
    }
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        sum += view.getInt32(dataOffset + (i * channels + c) * 4, true) / 2147483648;
      }
      mono[i] = sum / channels;
    }
  } else {
    throw new Error(`Unsupported bitsPerSample ${bitsPerSample}`);
  }

  return { samples: mono, sampleRate, channels: 1 };
}

/** TPDF dither (±1 LSB) for 16-bit quantization, matching dsp.ts. */
function dither16(s: number): number {
  return Math.max(-1, Math.min(1, s + (Math.random() - Math.random()) / 32768));
}

/** Encode mono Float32 PCM as 16-bit LE WAV. */
export function encodeWavMono(samples: Float32Array, sampleRate: number): Buffer {
  const channels = 1;
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = dither16(samples[i] || 0);
    const v = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    buffer.writeInt16LE(Math.max(-32768, Math.min(32767, v)), o);
    o += 2;
  }
  return buffer;
}

export function isWavBuffer(buffer: Buffer | Uint8Array): boolean {
  if (buffer.byteLength < 12) return false;
  const u8 = buffer instanceof Buffer ? buffer : Buffer.from(buffer);
  return u8.toString("ascii", 0, 4) === "RIFF" && u8.toString("ascii", 8, 12) === "WAVE";
}

/** Encode mono Float32 as stereo 16-bit LE WAV (L=R). RoEx mix requires stereo. */
export function encodeWavStereoFromMono(samples: Float32Array, sampleRate: number): Buffer {
  const channels = 2;
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = dither16(samples[i] || 0);
    const v = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    const clipped = Math.max(-32768, Math.min(32767, v));
    buffer.writeInt16LE(clipped, o);
    buffer.writeInt16LE(clipped, o + 2);
    o += 4;
  }
  return buffer;
}

/** Encode real left/right Float32 channels as a stereo 16- or 24-bit LE PCM WAV. */
export function encodeWavStereo(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  bitDepth: 16 | 24 = 16
): Buffer {
  const channels = 2;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const bitsPerSample = bytesPerSample * 8;
  const frames = Math.min(left.length, right.length);
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frames * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  const writeSample = (value: number, at: number) => {
    const s = Math.max(-1, Math.min(1, value || 0));
    if (bytesPerSample === 3) {
      const v = s < 0 ? Math.round(s * 8388608) : Math.round(s * 8388607);
      buffer.writeIntLE(Math.max(-8388608, Math.min(8388607, v)), at, 3);
    } else {
      const d = dither16(s);
      const v = d < 0 ? Math.round(d * 32768) : Math.round(d * 32767);
      buffer.writeInt16LE(Math.max(-32768, Math.min(32767, v)), at);
    }
  };
  let o = 44;
  for (let i = 0; i < frames; i++) {
    writeSample(left[i], o);
    writeSample(right[i], o + bytesPerSample);
    o += blockAlign;
  }
  return buffer;
}

/**
 * RoEx mixpreview expects stereo WAV (44.1/48 kHz, 16- or 24-bit).
 * - Stereo 16/24-bit integer PCM: returned byte-for-byte (no re-encode, no downmix).
 * - Stereo of another depth/float, or >2 channels: decoded keeping real L/R
 *   (first two channels) and re-encoded as stereo PCM (24-bit when the source is ≥24-bit).
 * - Mono: duplicated to L=R.
 * Any parse/decode problem falls back to the legacy mono-decode → stereo 16-bit path.
 */
export function ensureStereoWavForRoex(buffer: Buffer): Buffer {
  if (!isWavBuffer(buffer)) return Buffer.from(buffer);
  try {
    const info = parseWavHeader(buffer);
    if (info && info.dataSize > 0 && info.channels > 0 && info.sampleRate > 0) {
      const isPcm = info.audioFormat === 1;
      const isFloat = info.audioFormat === 3;
      const depth: 16 | 24 = info.bitsPerSample >= 24 ? 24 : 16;
      if (
        info.channels === 2 &&
        isPcm &&
        (info.bitsPerSample === 16 || info.bitsPerSample === 24)
      ) {
        return Buffer.from(buffer);
      }
      if (isPcm || isFloat) {
        const st = decodeWavStereo(buffer);
        if (st.left.length > 0) {
          // decodeWavStereo gives L=R for mono, real L/R (channels 0/1) otherwise
          return encodeWavStereo(st.left, info.channels === 1 ? st.left : st.right, st.sampleRate, depth);
        }
      }
    }
  } catch (e) {
    console.warn("[wav] stereo-preserving path failed; legacy mono fallback", e instanceof Error ? e.message : e);
  }
  const pcm = decodeWav(buffer);
  // Buffer.from normalizes Node Buffer typing (ArrayBuffer vs ArrayBufferLike)
  return Buffer.from(encodeWavStereoFromMono(pcm.samples, pcm.sampleRate));
}
