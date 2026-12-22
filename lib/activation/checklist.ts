/**
 * Pure state model for the first-song activation checklist:
 * Beat → Record → Booth (arrange) → Export.
 * All signals come from persisted server data so progress survives reloads/devices.
 */

export type ActivationStepId = "beat" | "record" | "booth" | "export";

export type ActivationSignals = {
  hasBeat: boolean;
  hasRecording: boolean;
  hasBoothArrangement: boolean;
  hasExport: boolean;
  /** Latest project to deep-link into, if any. */
  activeProjectId?: string | null;
  activeProjectTitle?: string | null;
};

export type BeatQuotaSummary = {
  isPaid: boolean;
  freeLimit: number;
  remaining: number;
  bonusBeats: number;
};

export type ActivationStep = {
  id: ActivationStepId;
  title: string;
  description: string;
  done: boolean;
  href: string;
  cta: string;
};

export type ActivationChecklist = {
  steps: ActivationStep[];
  completed: number;
  total: number;
  finished: boolean;
  activeProjectId: string | null;
  activeProjectTitle: string | null;
  beatQuota: BeatQuotaSummary | null;
};

const STEPS: Array<{
  id: ActivationStepId;
  title: string;
  description: string;
  pendingCta: string;
  doneCta: string;
  href: (activeProjectId: string | null) => string;
  signal: (s: ActivationSignals) => boolean;
}> = [
  {
    id: "beat",
    title: "Choose a beat",
    description: "Generate a custom AP beat or upload your own.",
    pendingCta: "Make a beat",
    doneCta: "Change beat",
    href: () => "/app/studio",
    signal: (s) => s.hasBeat,
  },
  {
    id: "record",
    title: "Record your vocals",
    description: "Open the Booth and capture a take over the beat.",
    pendingCta: "Record",
    doneCta: "Record more",
    href: (id) => (id ? `/app/studio/${id}` : "/app/studio"),
    signal: (s) => s.hasRecording,
  },
  {
    id: "booth",
    title: "Arrange & open Console",
    description: "Place takes across sections, then hand the song over to Console.",
    pendingCta: "Arrange",
    doneCta: "Open Console",
    href: (id) => (id ? `/app/studio/${id}` : "/app/studio"),
    signal: (s) => s.hasBoothArrangement,
  },
  {
    id: "export",
    title: "Export your song",
    description: "Mix in Console, unlock, and download your master.",
    pendingCta: "Export",
    doneCta: "Open Console",
    href: (id) => (id ? `/app/console/${id}` : "/app/studio"),
    signal: (s) => s.hasExport,
  },
];

export function buildActivationChecklist(
  signals: ActivationSignals,
  beatQuota: BeatQuotaSummary | null = null
): ActivationChecklist {
  const activeProjectId = signals.activeProjectId || null;
  const steps: ActivationStep[] = STEPS.map((step) => {
    const done = step.signal(signals);
    return {
      id: step.id,
      title: step.title,
      description: step.description,
      done,
      href: step.href(activeProjectId),
      cta: done ? step.doneCta : step.pendingCta,
    };
  });
  const completed = steps.filter((s) => s.done).length;
  return {
    steps,
    completed,
    total: steps.length,
    finished: completed === steps.length,
    activeProjectId,
    activeProjectTitle: signals.activeProjectTitle || null,
    beatQuota,
  };
}
