/**
 * Booth coaching — plain-language "digital producer" guidance (pure, no React).
 * - How to record each vocal part, with a concrete example, for artists who may not know the terms.
 * - Short setup tips for phone / laptop, headphones / speakers.
 * - One gentle, non-blaming hint after a take when the capture suggests the setup may be affecting it.
 * Never promises a sound quality; hints describe what we noticed and what often helps.
 */
import type { CaptureBleedAnalysis } from "@/lib/audio/capture-bleed-analysis";
import type { MonitorMode } from "@/lib/audio/speaker-monitor-duck";

export type CoachPartKind = "lead" | "double" | "harmony" | "adlib" | "background";

export type PartCoach = {
  /** One-line plain explanation of what this part is */
  what: string;
  /** 2–3 short steps */
  steps: string[];
  /** A concrete example the artist can copy */
  example: string;
};

export const PART_COACH: Record<CoachPartKind, PartCoach> = {
  lead: {
    what: "Your main vocal — the line people sing along to.",
    steps: [
      "Listen to the beat once and find where you come in.",
      "Sing it like you're performing it, not reading it.",
      "Fluffed a word? Keep going. You can try again after.",
    ],
    example: "Imagine one person singing straight to the listener. That's your lead.",
  },
  double: {
    what: "The same line, sung again on top of your lead to make it sound thicker.",
    steps: [
      "Your lead plays in your headphones. Sing along with it.",
      "Copy the same words, timing and melody as closely as you can.",
      "Match your lead's energy. Small differences are fine — they're what make it sound full.",
    ],
    example: "If your hook goes \"I'm on my way\", sing \"I'm on my way\" again exactly the same, right with your lead.",
  },
  harmony: {
    what: "The same words sung on different notes, so two voices blend together.",
    steps: [
      "Your lead plays in your headphones. Sing the same words with it.",
      "Start on a note a little higher (or lower) than your lead and follow its shape.",
      "Not sure which note? Hum a few until one sounds good with your lead, then sing that.",
    ],
    example: "Think of a choir: everyone sings \"oh-oh\" together, but some voices sit higher. That higher voice is a harmony.",
  },
  adlib: {
    what: "Short extra sounds in the gaps between your lines that add energy.",
    steps: [
      "Your lead plays in your headphones. Listen for the spaces where you're not singing.",
      "Drop in short words, echoes or sounds in those spaces.",
      "Keep them short and leave some gaps empty. Less is often more.",
    ],
    example: "After \"I'm on my way\", add a quick \"yeah!\", \"let's go\", or echo the last word: \"...way, way\".",
  },
  background: {
    what: "Soft hums or \"ooh\" and \"ahh\" sounds that sit behind your lead.",
    steps: [
      "Your lead plays in your headphones.",
      "Hum or sing a long \"ooh\" or \"ahh\" softly under it.",
      "Stay gentle and steady. It should feel like a cushion, not a second lead.",
    ],
    example: "Under a chorus, sing a long, quiet \"ooooh\" that holds while your lead sings the words.",
  },
};

export function partCoach(kind: string | null | undefined): PartCoach {
  const k = (kind || "lead") as CoachPartKind;
  return PART_COACH[k] || PART_COACH.lead;
}

export type DeviceKind = "phone" | "laptop" | "unknown";
export type MonitorKind = "headphones" | "bluetooth" | "speakers" | "unknown";

export function monitorKindFromMode(mode: MonitorMode | string | null | undefined): MonitorKind {
  switch (mode) {
    case "HEADPHONES":
    case "PHONE_HANDSET":
      return "headphones";
    case "AIRPODS":
    case "BLUETOOTH":
      return "bluetooth";
    case "PHONE_SPEAKER":
      return "speakers";
    default:
      return "unknown";
  }
}

export function detectDeviceKind(userAgent: string | null | undefined): DeviceKind {
  const ua = String(userAgent || "");
  if (!ua) return "unknown";
  if (/iPhone|iPod|Android.+Mobile|Mobile Safari|Windows Phone/i.test(ua)) return "phone";
  if (/iPad|Android/i.test(ua)) return "phone"; // tablets record like phones
  return "laptop";
}

/** Up to 4 short tips for this device and monitoring route, most useful first. */
export function setupTips(device: DeviceKind, monitor: MonitorKind): string[] {
  const tips: string[] = [];
  if (monitor === "speakers") {
    tips.push("Plug in headphones if you have them, so the beat doesn't leak into your mic.");
  } else if (monitor === "bluetooth") {
    tips.push("Wired headphones usually stay in time better than Bluetooth ones.");
  } else if (monitor === "unknown") {
    tips.push("Headphones help: the mic only hears your voice, not the beat.");
  }
  if (device === "phone") {
    tips.push("Hold the phone 15–20 cm from your mouth, slightly off-axis, with the bottom (the mic) pointing at you. Loudest notes should land in the meter's green zone (−12 to −6).");
    tips.push("Keep it still. A stand, a stack of books or a friend holding it all work.");
  } else if (device === "laptop") {
    tips.push("Sit close to the laptop and face its screen. The built-in mic is usually near the top.");
    tips.push("A plug-in USB mic or headset mic often picks up more detail than the built-in one.");
  } else {
    tips.push("Keep the mic 15–20 cm from your mouth, slightly off-axis, and stay at the same distance.");
  }
  tips.push("A small room with soft things — a closet of clothes, curtains, a bed — sounds less echoey than a big empty one.");
  tips.push("Turn off fans and AC if you can, and close the window.");
  return tips.slice(0, 4);
}

export type SetupHint = { title: string; body: string };

/**
 * At most one gentle hint after a take. Uses only the diagnostic analysis of the
 * original capture (never the processed audio). Returns null when nothing stands out
 * or the analysis is unavailable — silence is the default.
 */
export function assessTakeSetup(input: {
  monitor: MonitorKind;
  device: DeviceKind;
  analysis: Pick<
    CaptureBleedAnalysis,
    "ok" | "classification" | "vocalRms" | "vocalPeak" | "fullPeak" | "voiceToBackgroundRatio" | "vocalFrameCount"
  > | null;
}): SetupHint | null {
  const a = input.analysis;
  if (!a || !a.ok) return null;
  const peak = Math.max(a.vocalPeak ?? 0, a.fullPeak ?? 0);
  if (peak >= 0.99) {
    return {
      title: "Some loud moments may have distorted",
      body:
        input.device === "phone"
          ? "Moving the phone a little further away, or turning slightly to the side on big notes, often keeps it clean."
          : "Leaning back a little on loud notes often keeps it clean.",
    };
  }
  if (a.classification === "ACOUSTIC_BLEED" && input.monitor === "speakers") {
    return {
      title: "The mic may be picking up the beat",
      body: "It sounds like the beat is playing out loud. Headphones keep it out of your vocal, which gives the mix more room.",
    };
  }
  if (a.classification === "ACOUSTIC_BLEED") {
    return {
      title: "Some background sound came through",
      body: "There's some sound between your lines. Turning your headphones down a little, or recording somewhere quieter, often helps.",
    };
  }
  if ((a.vocalFrameCount ?? 0) > 0 && a.vocalRms != null && a.vocalRms < 0.03 && peak < 0.25) {
    return {
      title: "Your voice came through quite quietly",
      body:
        input.device === "phone"
          ? "Bringing the phone a bit closer — 15–20 cm from your mouth — usually helps."
          : "Sitting a bit closer to the mic usually helps.",
    };
  }
  if (a.voiceToBackgroundRatio != null && a.voiceToBackgroundRatio < 3) {
    return {
      title: "The room may be adding noise",
      body: "We heard a fair amount of sound around your voice. A smaller room with soft furnishings, or turning off a fan, often makes a difference.",
    };
  }
  return null;
}
