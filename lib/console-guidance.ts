export const GUIDE_DURATION_MS = 6000;
export type ClipTap = { id: string; at: number; x: number; y: number };
export function isClipDoubleTap(previous: ClipTap | null, current: ClipTap): boolean {
  return !!previous && previous.id === current.id && current.at - previous.at <= 350 && current.at > previous.at && Math.hypot(current.x - previous.x, current.y - previous.y) < 12;
}
export function isClipTap(start: { x: number; y: number }, end: { x: number; y: number }): boolean {
  return Math.hypot(end.x - start.x, end.y - start.y) < 6;
}

/**
 * Per-track AI guidance visibility (pure rules, tested independently).
 *
 * Guidance follows the track the artist clicked to record, but it is a
 * non-blocking panel — never an editing overlay: selection and dragging keep
 * working, Record stays reachable, and it never appears while recording,
 * counting in, or playing back. Dismissing it for a track keeps it hidden for
 * that track until the artist clicks the track again.
 */
export type TrackGuidanceVisibility = {
  /** AI guidance toggle. Off = track clicks show no guidance at all. */
  enabled: boolean;
  /** Track guidance was requested for (clicked/selected vocal track). */
  guidanceTrackId: string | null;
  /** Track the artist dismissed guidance for, if any. */
  dismissedTrackId: string | null;
  isRecording: boolean;
  isCountingIn: boolean;
  isPlaying: boolean;
};

export function shouldShowTrackGuidance(v: TrackGuidanceVisibility): boolean {
  if (!v.enabled) return false;
  if (!v.guidanceTrackId) return false;
  if (v.dismissedTrackId && v.dismissedTrackId === v.guidanceTrackId) return false;
  if (v.isRecording || v.isCountingIn || v.isPlaying) return false;
  return true;
}

/**
 * Guidance target after a track selection change. Only a vocal track the
 * artist can record into gets guidance; the beat and deselection clear it.
 * Busy states (recording / count-in / playback) suppress new guidance so a
 * click mid-take or mid-playback never pops a panel up afterwards.
 */
export function guidanceTrackOnSelect(input: {
  selectedTrackId: string | null;
  isVocalTrack: boolean;
  enabled: boolean;
  isRecording: boolean;
  isCountingIn: boolean;
  isPlaying: boolean;
}): string | null {
  if (!input.enabled) return null;
  if (!input.selectedTrackId || !input.isVocalTrack) return null;
  if (input.isRecording || input.isCountingIn || input.isPlaying) return null;
  return input.selectedTrackId;
}
