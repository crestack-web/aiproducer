import type { PcmStereo } from "../types";

/**
 * Apply stereo width: 0 = unchanged, 1 = strong widening, negative narrows
 * toward mono (verse "tighten" was a no-op when negatives clamped to 0).
 * constantPower=false (default): legacy soft pan (one side attenuated linearly).
 * constantPower=true: cos/sin equal-power law scaled by sqrt(2), so a centred source
 * keeps exactly its level (both gains 1 at pan 0) and the total power is constant.
 */
export function applyWidth(pcm: PcmStereo, width: number, pan = 0, constantPower = false): void {
  const w = Math.max(-0.7, Math.min(1, width));
  const p = Math.max(-1, Math.min(1, pan));
  let lg = 1;
  let rg = 1;
  if (p !== 0) {
    if (constantPower) {
      const theta = ((p + 1) * Math.PI) / 4;
      lg = Math.cos(theta) * Math.SQRT2;
      rg = Math.sin(theta) * Math.SQRT2;
    } else {
      lg = p <= 0 ? 1 : 1 - p;
      rg = p >= 0 ? 1 : 1 + p;
    }
  }
  for (let i = 0; i < pcm.left.length; i++) {
    const l = pcm.left[i] || 0;
    const r = pcm.right[i] || 0;
    const mid = 0.5 * (l + r);
    const side = 0.5 * (l - r);
    const sideW = side * Math.max(0, 1 + w * 1.4);
    pcm.left[i] = (mid + sideW) * lg;
    pcm.right[i] = (mid - sideW) * rg;
  }
}
