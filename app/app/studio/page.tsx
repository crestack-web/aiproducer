"use client";

import { Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { AppShell } from "@/components/app-shell";
import { stableAvatarSeed } from "@/components/artist-avatar";
import {
  useBeatAudio,
  BeatPreviewTransport,
  BeatPlayButton,
  BeatMoreButton,
  BeatActionsSheet,
} from "@/components/beat-preview-player";
import { BeatStemsPanel } from "@/components/beat-stems-panel";
import { analyzeAudioFile } from "@/lib/audio/beat-detect";
import { waitForBeatReady } from "@/lib/studio/poll-beat-ready";
import { useTheme } from "@/lib/theme";
import { grantedPlanForEmail, planDisplayName, resolveSubscriptionPlan } from "@/lib/subscription-grants";
import { ApPaywall } from "@/components/ap-paywall";
import { ApLoader } from "@/components/loading-states";
import { CREDITS_PER_USD } from "@/lib/credits/catalog";
import { DEFAULT_BEAT_CREDIT_COST } from "@/lib/music-generation/beat-credit";
import { trackTikTokEvent } from "@/components/tiktok-pixel";

const GENRES = [
  "R&B",
  "Afrobeats",
  "Amapiano",
  "Hip-Hop",
  "Trap",
  "Drill",
  "Pop",
  "Gospel",
  "Highlife",
  "Afro-fusion",
  "Dancehall",
  "Reggaeton",
  "Soul",
  "Neo-soul",
  "Lo-fi",
  "House",
  "EDM",
  "Indie",
  "Rock",
  "Jazz",
  "Country",
  "Folk",
  "Latin",
  "Hyperpop",
];
const MOODS = [
  "Emotional",
  "Confident",
  "Dark",
  "Romantic",
  "Energetic",
  "Chill",
  "Melancholic",
  "Uplifting",
  "Sensual",
  "Aggressive",
  "Hopeful",
  "Nostalgic",
  "Playful",
  "Spiritual",
  "Cinematic",
  "Dreamy",
];
const ENERGIES = [
  "Intimate",
  "Laid-back",
  "Driving",
  "Explosive",
  "Dreamy",
  "Aggressive",
  "Uplifting",
  "Hypnotic",
];
const INSTRUMENTATION = [
  "808-driven",
  "Heavy bass",
  "Log drum / Amapiano",
  "Acoustic guitar-led",
  "Electric guitar",
  "Keys / pad-led",
  "Piano-led",
  "Live drums",
  "Percussion-forward",
  "Synth-led",
  "Orchestral / strings",
  "Brass / horns",
  "Sparse minimal",
  "Sample-chop vibe",
];
const STYLE_PRESETS = [
  "Early Wizkid feel",
  "Tems atmosphere",
  "Burna groove",
  "2016 Drake melodic",
  "SZA late-night R&B",
  "Asake street energy",
  "Rema soft life",
  "Travis 808 world",
  "Gospel choir pocket",
  "Amapiano night drive",
];
const KEYS = [
  "C minor", "C# minor", "D minor", "Eb minor", "E minor", "F minor", "F# minor",
  "G minor", "Ab minor", "A minor", "Bb minor", "B minor",
  "C major", "D major", "Eb major", "E major", "F major", "G major", "A major", "Bb major",
];
const STRUCTURE_PRESETS = [
  "short intro, verse with space for vocals, fuller chorus, brief bridge or turnaround, outro",
  "intro, chorus hook, verse, chorus, bridge, final chorus, outro",
  "intro, drop/chorus, breakdown, drop/chorus, outro",
  "continuous loop, no clear sections, steady energy throughout",
];
const GROOVES = ["Straight", "Swung", "Shuffle", "Halftime", "Double-time", "Syncopated"];
const DENSITIES = ["Sparse", "Medium", "Busy"];
const BRIGHTNESSES = ["Dark", "Balanced", "Bright"];

type BeatTuning = {
  genre?: string;
  genreSecondary?: string;
  genreBlend?: number;
  mood?: string;
  tempo?: number;
  key?: string;
  structure?: string;
  energy?: string;
  instrumentation?: string;
  groove?: string;
  drumDensity?: string;
  brightness?: string;
  avoid?: string;
  referenceStyle?: string;
};
type SavedTuningPreset = { id: string; name: string; tuning: BeatTuning };
type TuningStore = { last?: BeatTuning | null; presets: SavedTuningPreset[] };
const TUNING_STORE_KEY = "ap.beatTuning.v1";

function loadTuningStore(): TuningStore {
  try {
    const raw = window.localStorage.getItem(TUNING_STORE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      return {
        last: parsed.last && typeof parsed.last === "object" ? parsed.last : null,
        presets: Array.isArray(parsed.presets)
          ? parsed.presets.filter((p: unknown) => !!p && typeof p === "object" && typeof (p as SavedTuningPreset).name === "string" && (p as SavedTuningPreset).tuning).slice(0, 12)
          : [],
      };
    }
  } catch {
    /* ignore unavailable storage */
  }
  return { last: null, presets: [] };
}

function saveTuningStore(store: TuningStore) {
  try {
    window.localStorage.setItem(TUNING_STORE_KEY, JSON.stringify(store));
  } catch {
    /* ignore unavailable storage */
  }
}

function tuningSummary(t: BeatTuning): string {
  const bits = [t.genre, t.genreSecondary ? `+ ${t.genreSecondary}` : "", t.key, t.groove, t.brightness].filter(Boolean);
  return bits.join(" · ");
}

type BeatQuotaInfo = {
  isPaid: boolean;
  freeLimit: number;
  freeBaseAllowance: number;
  bonusBeats: number;
  usedSuccessful: number;
  remaining: number;
  freeMaxDurationSec: number;
};
/** Beat length presets (seconds). Free tier: 60s and 90s only. */
const LENGTH_PRESETS = [60, 90, 120, 180, 240] as const;
const FREE_LENGTH_PRESETS = [60, 90] as const;
const FREE_MAX_SEC = 90;
const FREE_GEN_COUNT = 3;
type Project = {
  id: string;
  title: string;
  status: string;
  genre: string | null;
  mood: string | null;
  updated_at: string;
  has_beat?: boolean;
  has_master?: boolean;
  tempo?: number | null;
  beat_source?: string | null;
};

type ReadyBeat = {
  projectId: string;
  title: string;
  source: "ai" | "upload";
  genre?: string;
  mood?: string;
};

function statusLabel(s: string) {
  const m: Record<string, string> = {
    draft: "Draft",
    generating_beat: "Creating beat…",
    beat_ready: "Beat ready",
    analyzing: "Producer analyzing…",
    blueprint_ready: "Plan ready",
    recording: "Recording",
    processing: "Assembling…",
    mixing: "Mixing…",
    mastering: "Mastering…",
    complete: "Song ready",
    failed: "Needs attention",
  };
  return m[s] || s;
}

function StudioPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const startInConsole = searchParams.get("mode") === "console";
  const { colors: C } = useTheme();
  const [userName, setUserName] = useState("Artist");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [readyBeat, setReadyBeat] = useState<ReadyBeat | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [genre, setGenre] = useState("R&B");
  const [genreSecondary, setGenreSecondary] = useState("");
  const [genreBlend, setGenreBlend] = useState(70);
  const [mood, setMood] = useState("Emotional");
  const [prompt, setPrompt] = useState("");
  const [tempo, setTempo] = useState(104);
  const [musicKey, setMusicKey] = useState("");
  const [structure, setStructure] = useState("");
  const [beatDurationSec, setBeatDurationSec] = useState(90);
  const [createPanel, setCreatePanel] = useState<"sound" | "vibe" | "style" | "length">("sound");
  const [energy, setEnergy] = useState("Driving");
  const [instrumentation, setInstrumentation] = useState("808-driven");
  const [groove, setGroove] = useState("");
  const [drumDensity, setDrumDensity] = useState("");
  const [brightness, setBrightness] = useState("");
  const [avoid, setAvoid] = useState("");
  const [referenceStyle, setReferenceStyle] = useState("");
  const [beatQuota, setBeatQuota] = useState<BeatQuotaInfo | null>(null);
  const [tuningPresets, setTuningPresets] = useState<SavedTuningPreset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [presetSaving, setPresetSaving] = useState(false);
  const tuningHydrated = useRef(false);
  const [clarifyOpen, setClarifyOpen] = useState(false);
  const [limitMessage, setLimitMessage] = useState<string | null>(null);
  const [creditGate, setCreditGate] = useState<{
    message: string;
    creditCost: number;
    balance: number | null;
    needsTopUp: boolean;
    /** Project created by the rejected attempt — retried in place, not orphaned. */
    projectId: string | null;
  } | null>(null);
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [beatCreditCost, setBeatCreditCost] = useState(DEFAULT_BEAT_CREDIT_COST);
  const [paywallForCredits, setPaywallForCredits] = useState(false);
  const [tweakSection, setTweakSection] = useState("chorus");
  const [tweakPrompt, setTweakPrompt] = useState("");
  const [tweaking, setTweaking] = useState(false);
  const [beatVersions, setBeatVersions] = useState<
    {
      id: string;
      audio_url: string | null;
      label: string;
      is_active?: boolean;
      edit_section?: string | null;
      tuning?: BeatTuning | null;
    }[]
  >([]);
  const [versionsProjectId, setVersionsProjectId] = useState<string | null>(null);
  const [selectingBeatId, setSelectingBeatId] = useState<string | null>(null);
  const [editGateModal, setEditGateModal] = useState(false);
  const [subscribePaywallOpen, setSubscribePaywallOpen] = useState(false);
  const [subscribePaywallProjectId, setSubscribePaywallProjectId] = useState<string | null>(null);
  const [beatPay, setBeatPay] = useState<{
    projectId: string;
    title: string;
    amountUsd: number;
    currency?: string;
    chargeMajor?: number;
  } | null>(null);
  const [beatPayBusy, setBeatPayBusy] = useState(false);
  const [isPaidPlan, setIsPaidPlan] = useState(false);



  const [beatMode, setBeatMode] = useState<"ai" | "upload" | "create">("ai");
  const [beatFile, setBeatFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [beatMenuId, setBeatMenuId] = useState<string | null>(null);
  const beatAudio = useBeatAudio({ onError: (message) => setError(message) });
  const {
    playingId,
    loadingId: loadingPlayId,
    currentTime,
    duration,
    toggle: togglePlayBeat,
    seek,
    skip,
    stopIfPlaying,
    ensureUrl: ensureBeatUrl,
  } = beatAudio;
  const tempoLabel = tempo < 90 ? "Slow" : tempo < 125 ? "Medium" : "Fast";


  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user || cancelled) return;
        const { data: profile } = await supabase
          .from("profiles")
          .select("subscription_plan, plan, metadata")
          .eq("id", user.id)
          .maybeSingle();
        if (cancelled) return;
        if (grantedPlanForEmail(user.email)) {
          setIsPaidPlan(true);
          return;
        }
        if (!profile) return;
        const plan = String(
          (profile as { subscription_plan?: string }).subscription_plan ||
            (profile as { plan?: string }).plan ||
            ""
        ).toLowerCase();
        const meta = (profile as { metadata?: Record<string, unknown> }).metadata;
        const mp =
          meta && typeof meta === "object"
            ? String(meta.plan || meta.subscription_plan || "").toLowerCase()
            : "";
        setIsPaidPlan(plan === "creator" || plan === "band" || plan === "pro" || mp === "creator" || mp === "band" || mp === "pro");
      } catch {
        /* stay free */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (cancelled) return;
        if (!user) {
          router.replace("/auth?mode=login");
          return;
        }
        const { data: profile } = await supabase
          .from("profiles")
          .select("display_name, genre")
          .eq("id", user.id)
          .maybeSingle();
        if (cancelled) return;
        setUserName(profile?.display_name || user.email?.split("@")[0] || "Artist");
        setUserEmail(user.email || null);
        setUserId(user.id);
        if (profile?.genre) setGenre(profile.genre);
        const stored = loadTuningStore();
        setTuningPresets(stored.presets);
        if (stored.last) applyTuning(stored.last);
        tuningHydrated.current = true;
        const res = await fetch("/api/projects", { cache: "no-store" });
        if (!res.ok) throw new Error("Could not refresh your projects");
        const json = await res.json();
        if (!cancelled) {
          setProjects((json.projects || []).filter((p: Project) => p.status !== "draft" && (p.status !== "failed" || p.has_beat)));
          setError(null);
        }
        try {
          const wr = await fetch("/api/credits/wallet", { cache: "no-store" });
          if (wr.ok && !cancelled) {
            const wj = await wr.json();
            if (typeof wj?.wallet?.balance === "number") setCreditBalance(wj.wallet.balance);
            if (typeof wj?.catalog?.beatCreditCost === "number" && wj.catalog.beatCreditCost > 0) {
              setBeatCreditCost(wj.catalog.beatCreditCost);
            }
            if (wj?.beatQuota && typeof wj.beatQuota === "object") setBeatQuota(wj.beatQuota);
          }
        } catch {
          /* wallet is advisory — the server still enforces the balance */
        }
      } catch (e) {
        // Keep the last real list visible during a temporary network failure.
        if (!cancelled && e instanceof Error) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function measureBeatFile(file: File) {
    try {
      const a = await analyzeAudioFile(file);
      return {
        duration_ms: a.duration_ms,
        bpm: a.bpm,
        bpm_confidence: a.confidence,
        beat_times_ms: a.beat_times_ms.slice(0, 400),
        analysis_source: "client_energy_acf" as const,
      };
    } catch (e) {
      console.warn("beat analysis failed, using form tempo", e);
      return {
        duration_ms: null as number | null,
        bpm: tempo,
        bpm_confidence: null as number | null,
        beat_times_ms: [] as number[],
        analysis_source: null as string | null,
      };
    }
  }

  async function uploadCustomBeat(projectId: string, file: File) {
    const measured = await measureBeatFile(file);
    const effectiveBpm =
      measured.bpm_confidence != null && measured.bpm_confidence >= 0.12
        ? Math.round(measured.bpm)
        : tempo;
    const contentType = (file.type && file.type.trim()) || "audio/wav";
    const MAX_DIRECT = 4 * 1024 * 1024;

    async function uploadViaServerForm() {
      const form = new FormData();
      form.append("file", file);
      form.append("genre", genre);
      form.append("mood", mood);
      form.append("tempo", String(effectiveBpm));
      form.append("bpm", String(effectiveBpm));
      if (measured.duration_ms) form.append("duration_ms", String(measured.duration_ms));
      if (measured.bpm_confidence != null) form.append("bpm_confidence", String(measured.bpm_confidence));
      if (measured.analysis_source) form.append("analysis_source", measured.analysis_source);
      form.append("measured_bpm", measured.bpm != null ? String(measured.bpm) : "");
      const beatRes = await fetch(`/api/projects/${projectId}/beat`, { method: "POST", body: form });
      if (!beatRes.ok) {
        const err = await beatRes.json().catch(() => ({}));
        throw new Error(
          (typeof err.error === "string" && err.error) ||
            "Beat upload failed on server (multipart). Check R2 env on Vercel."
        );
      }
    }

    // Prefer browser → R2 presigned PUT; fall back to server multipart for smaller files.
    const signRes = await fetch(`/api/projects/${projectId}/beat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "sign", filename: file.name, contentType, size: file.size }),
    });

    if (!signRes.ok) {
      const j = await signRes.json().catch(() => ({}));
      if (file.size <= MAX_DIRECT) {
        await uploadViaServerForm();
        return;
      }
      throw new Error(
        (typeof j.error === "string" && j.error) ||
          "Could not start beat upload (sign). Check R2_ACCOUNT_ID / R2_BUCKET_NAME / R2_ENDPOINT on Vercel."
      );
    }

    const signed = await signRes.json();
    if (!signed?.signedUrl || !signed?.path) {
      if (file.size <= MAX_DIRECT) {
        await uploadViaServerForm();
        return;
      }
      throw new Error("Beat upload sign returned no URL");
    }

    const putCt = (typeof signed.contentType === "string" && signed.contentType) || contentType;
    let put: Response;
    try {
      put = await fetch(signed.signedUrl as string, {
        method: "PUT",
        headers: { "Content-Type": putCt },
        body: file,
      });
    } catch (netErr) {
      // Typical: CORS blocked or network to R2 failed
      if (file.size <= MAX_DIRECT) {
        await uploadViaServerForm();
        return;
      }
      throw new Error(
        `Beat storage PUT blocked (${netErr instanceof Error ? netErr.message : "network"}). ` +
          "Add CORS on the R2 bucket for https://apstudio.site (PUT, Content-Type)."
      );
    }

    if (!put.ok) {
      if (file.size <= MAX_DIRECT) {
        await uploadViaServerForm();
        return;
      }
      throw new Error(
        `Beat storage PUT failed (${put.status}). ` +
          "For 403: R2 CORS must allow origin https://apstudio.site and header Content-Type."
      );
    }

    const completeRes = await fetch(`/api/projects/${projectId}/beat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "complete",
        path: signed.path,
        filename: file.name,
        contentType: putCt,
        size: file.size,
        genre,
        mood,
        tempo: effectiveBpm,
        bpm: effectiveBpm,
        duration_ms: measured.duration_ms,
        bpm_confidence: measured.bpm_confidence,
        beat_times_ms: measured.beat_times_ms,
        analysis_source: measured.analysis_source,
      }),
    });
    if (!completeRes.ok) {
      const j = await completeRes.json().catch(() => ({}));
      throw new Error(
        (typeof j.error === "string" && j.error) ||
          "Beat file reached storage but could not be registered (complete step)."
      );
    }
  }

  async function discardFailedProject(projectId: string) {
    try {
      await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
    } catch {
      /* best-effort */
    }
  }

  async function loadBeatVersions(projectId: string) {
    try {
      const res = await fetch(`/api/projects/${projectId}/beats`);
      if (!res.ok) return;
      const j = await res.json();
      if (Array.isArray(j.beats)) {
        setBeatVersions(j.beats);
        setVersionsProjectId(projectId);
      }
    } catch {
      /* ignore */
    }
  }

  async function selectBeatVersion(projectId: string, beatId: string) {
    setSelectingBeatId(beatId);
    try {
      const res = await fetch(`/api/projects/${projectId}/beats`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ select_beat_id: beatId }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(typeof j.error === "string" ? j.error : "Could not select version");
      }
      await loadBeatVersions(projectId);
      // refresh signed URL for player
      void togglePlayBeat(projectId);
      stopIfPlaying(projectId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Select failed");
    } finally {
      setSelectingBeatId(null);
    }
  }

  const tuningFields = {
    genreSecondary: genreSecondary || undefined,
    genreBlend: genreSecondary ? genreBlend : undefined,
    key: musicKey || undefined,
    structure: structure.trim() || undefined,
    groove: groove || undefined,
    drumDensity: drumDensity || undefined,
    brightness: brightness || undefined,
    avoid: avoid.trim() || undefined,
  };

  function currentTuning(): BeatTuning {
    return {
      genre,
      ...tuningFields,
      mood,
      tempo,
      energy,
      instrumentation,
      referenceStyle: referenceStyle.trim() || undefined,
    };
  }

  function applyTuning(t: BeatTuning) {
    if (typeof t.genre === "string" && t.genre) setGenre(t.genre);
    setGenreSecondary(typeof t.genreSecondary === "string" ? t.genreSecondary : "");
    setGenreBlend(typeof t.genreBlend === "number" ? t.genreBlend : 70);
    if (typeof t.mood === "string" && t.mood) setMood(t.mood);
    if (typeof t.tempo === "number" && t.tempo >= 40 && t.tempo <= 200) setTempo(t.tempo);
    setMusicKey(typeof t.key === "string" ? t.key : "");
    setStructure(typeof t.structure === "string" ? t.structure : "");
    if (typeof t.energy === "string" && t.energy) setEnergy(t.energy);
    setInstrumentation(typeof t.instrumentation === "string" ? t.instrumentation : "808-driven");
    setGroove(typeof t.groove === "string" ? t.groove : "");
    setDrumDensity(typeof t.drumDensity === "string" ? t.drumDensity : "");
    setBrightness(typeof t.brightness === "string" ? t.brightness : "");
    setAvoid(typeof t.avoid === "string" ? t.avoid : "");
    setReferenceStyle(typeof t.referenceStyle === "string" ? t.referenceStyle : "");
  }

  useEffect(() => {
    if (!tuningHydrated.current) return;
    saveTuningStore({ ...loadTuningStore(), last: currentTuning() });
  }, [
    genre, genreSecondary, genreBlend, mood, tempo, musicKey, structure,
    energy, instrumentation, groove, drumDensity, brightness, avoid, referenceStyle,
  ]);

  function savePreset() {
    const name = presetName.trim().slice(0, 32);
    if (!name) return;
    const preset: SavedTuningPreset = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      tuning: currentTuning(),
    };
    const next = [preset, ...tuningPresets].slice(0, 12);
    setTuningPresets(next);
    saveTuningStore({ ...loadTuningStore(), presets: next });
    setPresetName("");
    setPresetSaving(false);
  }

  function deletePreset(id: string) {
    const next = tuningPresets.filter((p) => p.id !== id);
    setTuningPresets(next);
    saveTuningStore({ ...loadTuningStore(), presets: next });
  }

  function surpriseMe() {
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!;
    const primary = pick(GENRES);
    const secondary = Math.random() < 0.65 ? pick(GENRES.filter((g) => g !== primary)) : "";
    applyTuning({
      genre: primary,
      genreSecondary: secondary,
      genreBlend: 60 + Math.floor(Math.random() * 3) * 10,
      mood: pick(MOODS),
      energy: pick(ENERGIES),
      tempo: 80 + Math.floor(Math.random() * 41),
      key: Math.random() < 0.7 ? pick(KEYS) : "",
      structure: Math.random() < 0.5 ? pick(STRUCTURE_PRESETS) : "",
      instrumentation: pick(INSTRUMENTATION),
      groove: pick(GROOVES),
      drumDensity: pick(DENSITIES),
      brightness: pick(BRIGHTNESSES),
      avoid: "",
      referenceStyle: "",
    });
  }

  async function tweakReadyBeat() {
    if (!readyBeat?.projectId || !tweakPrompt.trim()) return;
    if (!isPaidPlan) {
      setEditGateModal(true);
      return;
    }
    setTweaking(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${readyBeat.projectId}/generate-beat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          genre,
          ...tuningFields,
          mood,
          tempo,
          prompt: tweakPrompt.trim(),
          energy,
          instrumentation,
          duration_sec: beatDurationSec,
          kind: "full",
          editSection: tweakSection,
          billable: true,
          forceBillable: true,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = (j.details as { code?: string } | undefined)?.code;
        if (code === "BEAT_EDIT_PAID_ONLY") {
          setEditGateModal(true);
          return;
        }
        throw new Error(typeof j.error === "string" ? j.error : "Could not rework section");
      }
      await loadBeatVersions(readyBeat.projectId);
      stopIfPlaying(readyBeat.projectId);
      setTweakPrompt("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Section edit failed");
    } finally {
      setTweaking(false);
    }
  }

  async function openBeatCreator() {
    if (!userEmail || userEmail.trim().toLowerCase() !== "crestack@gmail.com") {
      setError("Beat creator is not available on your account yet.");
      return;
    }
    if (creating) return;
    setCreating(true);
    setError(null);
    setLimitMessage(null);
    try {
      const createRes = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: prompt.trim() || `${mood} ${genre}`.trim() || "Beat Studio",
          genre,
          mood,
          tempo,
          prompt: prompt.trim() || undefined,
        }),
      });
      if (!createRes.ok) {
        const j = await createRes.json().catch(() => ({}));
        throw new Error(typeof j.error === "string" ? j.error : "Could not start Beat Studio");
      }
      const json = await createRes.json();
      const project = json.project || json;
      if (!project?.id) throw new Error("No project id");
      router.push(`/app/beat-studio/${project.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open Beat Studio");
    } finally {
      setCreating(false);
    }
  }

  async function refreshWallet(): Promise<{ balance: number | null; cost: number }> {
    try {
      const res = await fetch("/api/credits/wallet", { cache: "no-store" });
      if (res.ok) {
        const j = await res.json();
        const balance = typeof j?.wallet?.balance === "number" ? j.wallet.balance : creditBalance;
        const cost =
          typeof j?.catalog?.beatCreditCost === "number" && j.catalog.beatCreditCost > 0
            ? j.catalog.beatCreditCost
            : beatCreditCost;
        if (typeof j?.wallet?.balance === "number") setCreditBalance(j.wallet.balance);
        if (typeof j?.catalog?.beatCreditCost === "number" && j.catalog.beatCreditCost > 0) {
          setBeatCreditCost(j.catalog.beatCreditCost);
        }
        if (j?.beatQuota && typeof j.beatQuota === "object") setBeatQuota(j.beatQuota);
        return { balance, cost };
      }
    } catch {
      /* wallet is advisory — the server still enforces the balance */
    }
    return { balance: creditBalance, cost: beatCreditCost };
  }

  function openCreditsPaywall() {
    setPaywallForCredits(true);
    setSubscribePaywallProjectId(null);
    setSubscribePaywallOpen(true);
  }

  /**
   * Long/free-exhausted beats are paid with AP Credits, not a separate dollar
   * charge. Show a credit confirmation when the artist can afford it; when the
   * wallet is short, open the credit-pack modal instead.
   */
  async function openBeatCreditGate(message: string, cost?: number, projectId?: string) {
    const wallet = await refreshWallet();
    const creditCost = Math.max(1, Math.floor(cost ?? wallet.cost));
    setLimitMessage(message);
    setError(null);
    if (wallet.balance != null && wallet.balance < creditCost) {
      setCreditGate(null);
      openCreditsPaywall();
      return;
    }
    setCreditGate({
      message,
      creditCost,
      balance: wallet.balance,
      needsTopUp: false,
      projectId: projectId ?? null,
    });
  }

  async function createAndGenerate(opts?: { billable?: boolean; projectId?: string }) {

    if (creating) return; // one generation at a time (client)
    setCreating(true);
    setError(null);
    setLimitMessage(null);
    // A project created by this call can be discarded on failure; a project
    // passed in (credit retry of a rejected attempt) must be kept.
    let createdProjectId: string | null = null;
    let activeProjectId: string | null = opts?.projectId ?? null;
    try {
      if (beatMode === "upload" && !beatFile) throw new Error("Choose a beat file to upload");

      // Longer-than-free beats are paid with credits for free-tier artists
      // only. Paid plans include long beats and are never charged here.
      if (beatMode === "ai" && !isPaidPlan && beatDurationSec > FREE_MAX_SEC && !opts?.billable) {
        await openBeatCreditGate(
          `Free beats are limited to ${FREE_MAX_SEC}s. Continue with a ${beatDurationSec}s beat for ${beatCreditCost} AP Credits, or choose ${FREE_MAX_SEC}s or shorter.`,
          undefined,
          opts?.projectId
        );
        setCreating(false);
        return;
      }

      if (beatMode === "ai") {
        const p = prompt.trim().toLowerCase();
        const vague =
          !p ||
          p.length < 12 ||
          /^(make|create|give|generate)\s+(me\s+)?(a\s+)?(beat|track|instrumental)/i.test(p);
        if (vague && !clarifyOpen && !energy && !instrumentation) {
          setClarifyOpen(true);
          setCreating(false);
          setError("Quick check — pick energy and instrumentation so AP can match what you hear.");
          return;
        }
        setClarifyOpen(true); // show advanced controls if not already
      }

      let project: { id: string };
      if (opts?.projectId) {
        // Retry in place: the rejected attempt already created this project.
        project = { id: opts.projectId };
      } else {
        const createRes = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title:
              beatMode === "upload" && beatFile
                ? beatFile.name.replace(/\.[^.]+$/, "")
                : `${mood} ${genre}`,
            genre,
            mood,
            tempo,
            prompt: prompt.trim() || undefined,
          }),
        });
        if (!createRes.ok) {
          const j = await createRes.json().catch(() => ({}));
          throw new Error(typeof j.error === "string" ? j.error : "Could not start session");
        }
        ({ project } = (await createRes.json()) as { project: { id: string } });
        createdProjectId = project.id;
        activeProjectId = project.id;
      }

      if (beatMode === "upload") {
        await uploadCustomBeat(project.id, beatFile!);
      } else {
        const beatRes = await fetch(`/api/projects/${project.id}/generate-beat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            genre,
            ...tuningFields,
            mood,
            tempo,
            prompt: prompt.trim() || undefined,
            energy,
            instrumentation,
            referenceStyle: referenceStyle.trim() || undefined,
            duration_sec: beatDurationSec,
            kind: "full",
            billable: Boolean(opts?.billable),
            forceBillable: Boolean(opts?.billable),
            // Each user action is its own chargeable attempt. Without this the
            // server reuses the project-wide default key, so a retry after a
            // failed/refunded billable beat would not be charged again.
            idempotencyKey: `studio:${project.id}:${Date.now().toString(36)}:${Math.random()
              .toString(36)
              .slice(2, 10)}`,
          }),
        });
        const beatJson = await beatRes.json().catch(() => ({}));
        if (!beatRes.ok) {
          const j = beatJson as Record<string, unknown>;
          if (
            j.errorType === "LIMIT_EXCEEDED" ||
            j.code === "BEAT_GEN_LIMIT" ||
            j.code === "FREE_DURATION_EXCEEDED" ||
            j.code === "FREE_COUNT_EXCEEDED" ||
            j.code === "SEQUENTIAL_FREE_BLOCKED"
          ) {
            const details = (j.details || {}) as {
              code?: string;
              estimatedCostUsd?: number;
              canBillable?: boolean;
              canSubscribe?: boolean;
              upgradePath?: string;
              freeMaxDurationSec?: number;
              needsCredits?: boolean;
              cost?: number;
              balance?: number;
            };
            const limitCode =
              (typeof details.code === "string" && details.code) ||
              (typeof j.code === "string" ? j.code : undefined);
            const msg =
              typeof j.error === "string"
                ? j.error
                : "Free beat limit — finish your current free beat, subscribe, or continue with credits.";
            setLimitMessage(msg);
            if (limitCode === "PER_SONG_BEAT_GEN_LIMIT" || details.upgradePath === "upload_beat") {
              setBeatMode("upload");
              setError(msg);
            } else if (limitCode === "BEAT_GEN_IN_FLIGHT") {
              setError(null);
            } else if (limitCode === "BEAT_NEEDS_CREDITS" || details.needsCredits) {
              // Wallet is short — take the artist straight to credit packs.
              setCreditGate(null);
              setError(null);
              openCreditsPaywall();
            } else if (
              limitCode === "FREE_DURATION_EXCEEDED" ||
              limitCode === "SEQUENTIAL_FREE_BLOCKED" ||
              limitCode === "FREE_COUNT_EXCEEDED" ||
              details.canBillable
            ) {
              // Pay with AP Credits; open the pack picker if the wallet is short.
              await openBeatCreditGate(
                msg,
                typeof details.cost === "number" ? details.cost : undefined,
                project.id
              );
            } else {
              setError(msg);
            }
            throw new Error(msg);
          }
          throw new Error(
            (typeof j.error === "string" && j.error) || "Beat generation failed (not upload)"
          );
        }

        const waitResult = await waitForBeatReady(
          project.id,
          beatJson as { status?: string; beat?: { audio_path?: string } | null }
        );
        if (!waitResult.ok && waitResult.reason === "failed") {
          throw new Error("Beat generation failed. Try again.");
        }
        // timeout: keep the project — beat may still finish; show it in Your beats
      }

      // AI beats: build section plan in background. Uploaded beats never auto-plan —
      // artist chooses "Let AP Plan" or "Build from scratch" (or open Console with no plan).
      if (beatMode === "ai") {
        void fetch(`/api/projects/${project.id}/analyze`, { method: "POST" }).then(async (analyzeRes) => {
          if (!analyzeRes.ok) {
            const j = await analyzeRes.json().catch(() => ({}));
            console.warn("analyze/plan", j);
          }
        });
      } else {
        // Mark plan mode pending so Booth does not assume an AI blueprint exists
        void fetch(`/api/projects/${project.id}/plan`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set_mode", mode: "scratch" }),
        }).catch(() => undefined);
      }

      const title =
        beatMode === "upload" && beatFile
          ? beatFile.name.replace(/\.[^.]+$/, "")
          : `${mood} ${genre}`;
      const source: "ai" | "upload" = beatMode === "upload" ? "upload" : "ai";

      // Stay on Studio — show player + CTAs (do not auto-jump to plan/booth)
      void loadBeatVersions(project.id);
        setReadyBeat({
        projectId: project.id,
        title,
        source,
        genre,
        mood,
      });
      createdProjectId = null; // prevent discard on success path
      activeProjectId = null;

      // Refresh list so Your beats updates
      try {
        const res = await fetch("/api/projects");
        if (res.ok) {
          const json = await res.json();
          setProjects((json.projects || []).filter((x: Project) => x.status !== "draft"));
        }
      } catch {
        /* ignore */
      }

      // Auto-load preview in player
      void togglePlayBeat(project.id);
    } catch (e) {
      // Never delete a project that already has a beat (poll timeout / UI error after success)
      if (activeProjectId) {
        // An AI request may already have generated/billed audio even if delivery
        // fails. Never cascade-delete its project on an uncertain response.
        let keep = beatMode === "ai" || !createdProjectId;
        try {
          const res = await fetch("/api/projects");
          if (res.ok) {
            const json = await res.json();
            const row = (json.projects || []).find((x: Project) => x.id === activeProjectId);
            if (row?.has_beat || (row?.status && row.status !== "draft" && row.status !== "failed")) {
              keep = true;
              setReadyBeat({
                projectId: activeProjectId,
                title:
                  beatMode === "upload" && beatFile
                    ? beatFile.name.replace(/\.[^.]+$/, "")
                    : `${mood} ${genre}`,
                source: beatMode === "upload" ? "upload" : "ai",
                genre,
                mood,
              });
              setProjects((json.projects || []).filter((x: Project) => x.status !== "draft" && (x.status !== "failed" || x.has_beat)));
              if (row.has_beat) {
                setError(null);
                void loadBeatVersions(activeProjectId);
                void togglePlayBeat(activeProjectId);
                return;
              }
            }
          }
        } catch {
          /* ignore */
        }
        if (!keep && createdProjectId) await discardFailedProject(createdProjectId);
      }
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      // Beat attempts debit/refund credits and consume free slots — keep the
      // shown balance and free-beat quota in sync whether they succeeded or failed.
      void refreshWallet();
      setCreating(false);
    }
  }

  async function signOut() {
    await createClient().auth.signOut();
    router.replace("/");
  }


  const beats = projects.filter(
    (p) =>
      p.has_beat ||
      [
        "beat_ready",
        "analyzing",
        "blueprint_ready",
        "recording",
        "generating_beat",
        "processing",
        "complete",
        "completed",
      ].includes(p.status)
  );

  async function downloadBeat(projectId: string, title: string) {
    try {
      // Same-origin attachment stream — avoids signed URL opening in-browser player
      const res = await fetch(`/api/projects/${projectId}/beat/download`, {
        credentials: "same-origin",
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        if (
          res.status === 402 ||
          j.code === "PAYMENT_REQUIRED" ||
          j.code === "PAYWALL" ||
          j.reason === "payment_required"
        ) {
          const cost = typeof j.beatCostUsd === "number" ? j.beatCostUsd : 0.5;
          setBeatPay({ projectId, title, amountUsd: cost, currency: j.currency, chargeMajor: j.chargeMajor });
          setError(null);
          return;
        }
        throw new Error(typeof j.error === "string" ? j.error : "Could not download beat");
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const match = /filename="([^"]+)"/i.exec(cd);
      const filename =
        match?.[1] ||
        `${(title || "beat").replace(/[^\w\-]+/g, "-").slice(0, 48)}.mp3`;
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      a.rel = "noopener";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed");
    }
  }


  async function startBeatCheckout() {
    if (!beatPay) return;
    setBeatPayBusy(true);
    const tiktokCheckout = {
      contents: [
        {
          content_id: "beat_license",
          content_type: "product",
          content_name: beatPay.title
            ? `Beat license — ${beatPay.title}`.slice(0, 120)
            : "Beat license",
        },
      ],
      value: beatPay.amountUsd,
      currency: "USD",
    };
    trackTikTokEvent("InitiateCheckout", tiktokCheckout);
    try {
      const res = await fetch(`/api/projects/${beatPay.projectId}/beat/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof j.error === "string" ? j.error : "Could not start payment");
      }
      if (j.unlocked) {
        setBeatPay(null);
        // Already unlocked — retry download
        void downloadBeat(beatPay.projectId, beatPay.title);
        return;
      }
      if (typeof j.checkoutUrl === "string" && j.checkoutUrl) {
        trackTikTokEvent("AddPaymentInfo", tiktokCheckout);
        window.location.href = j.checkoutUrl;
        return;
      }
      throw new Error("No checkout URL returned");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Payment failed to start");
    } finally {
      setBeatPayBusy(false);
    }
  }

  async function deleteBeatProject(projectId: string) {
    if (!confirm("Delete this beat and its session? This cannot be undone.")) return;
    setDeletingId(projectId);
    try {
      stopIfPlaying(projectId);
      const res = await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(typeof j.error === "string" ? j.error : "Could not delete");
      }
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setDeletingId(null);
    }
  }



  const chip = (on: boolean): CSSProperties => ({
    minHeight: 40,
    display: "inline-flex",
    alignItems: "center",
    padding: "7px 12px",
    borderRadius: 999,
    border: on ? "1px solid #FFFFFF" : "1px solid rgba(255,255,255,0.10)",
    background: on ? "#FFFFFF" : "rgba(255,255,255,0.04)",
    color: on ? "#0B0A0F" : C.textMuted,
    fontSize: 12,
    fontWeight: on ? 600 : 450,
    cursor: "pointer",
    fontFamily: "inherit",
    lineHeight: 1.2,
    whiteSpace: "nowrap" as const,
  });

  const fieldLabel = (extra?: CSSProperties): CSSProperties => ({
    fontSize: 10.5,
    fontWeight: 600,
    color: C.textFaint,
    letterSpacing: 0.5,
    marginBottom: 6,
    textTransform: "uppercase",
    ...extra,
  });

  const textField: CSSProperties = {
    width: "100%",
    boxSizing: "border-box",
    borderRadius: 10,
    border: `1px solid ${C.border}`,
    background: C.bgDeep,
    color: C.text,
    padding: "8px 10px",
    fontSize: 16,
    fontFamily: "inherit",
  };

  const panelTab = (on: boolean): CSSProperties => ({
    flex: 1,
    minHeight: 40,
    padding: "8px 6px",
    border: "none",
    borderRadius: 999,
    background: on ? "rgba(255,255,255,0.12)" : "transparent",
    color: on ? "#F5F6FA" : C.textFaint,
    fontSize: 12,
    fontWeight: on ? 650 : 500,
    cursor: "pointer",
    fontFamily: "inherit",
    letterSpacing: 0.2,
  });

  const modeTab = (on: boolean): CSSProperties => ({
    flex: 1,
    minHeight: 40,
    padding: "8px 12px",
    borderRadius: 999,
    border: "none",
    background: on ? "#FFFFFF" : "transparent",
    color: on ? "#0B0A0F" : C.textMuted,
    fontSize: 12.5,
    fontWeight: on ? 650 : 500,
    cursor: "pointer",
    fontFamily: "inherit",
  });


  useEffect(() => {
    if (
      beatMode === "create" &&
      userEmail &&
      userEmail.trim().toLowerCase() !== "crestack@gmail.com"
    ) {
      setBeatMode("ai");
    }
  }, [beatMode, userEmail]);

  const canUseBeatCreator =
    !!userEmail && userEmail.trim().toLowerCase() === "crestack@gmail.com";

  return (
    <AppShell active="studio" userName={userName} userSeed={stableAvatarSeed({ userId, email: userEmail, name: userName })} onSignOut={signOut}>
      <div
        style={{
          width: "100%",
          maxWidth: 720,
          margin: "0 auto",
          padding: "28px 20px 40px",
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          alignItems: "stretch",
        }}
      >
        <style>{`
          .ap-studio-cta-bar { position: sticky; bottom: 16px; z-index: 35; margin: 14px -16px -18px; padding: 12px 16px calc(12px + env(safe-area-inset-bottom, 0px)); border-top: 1px solid rgba(255,255,255,0.08); border-radius: 0 0 28px 28px; background: rgba(10,11,16,0.72); backdrop-filter: blur(14px) saturate(140%); -webkit-backdrop-filter: blur(14px) saturate(140%); }
          @media (max-width: 899px) { .ap-studio-cta-bar { bottom: calc(94px + env(safe-area-inset-bottom, 0px)); } }
        `}</style>
        <h1 style={{ fontFamily: '"Fraunces", Georgia, serif', fontSize: "clamp(1.6rem, 6vw, 2.1rem)", fontWeight: 600, letterSpacing: "-0.01em", lineHeight: 1.05, margin: "0 0 8px", color: "#F4F1EC" }}>
          Create your beat
        </h1>
        <p style={{ color: "#8E92A0", fontSize: 14, lineHeight: 1.45, margin: "0 0 18px", maxWidth: "100%" }}>
          Describe it, shape the sound, then let AP build it.
        </p>

        <div
          style={{
            width: "100%",
            boxSizing: "border-box",
            background: "linear-gradient(180deg, #1A1B24 0%, #13141B 100%)",
            border: "1px solid rgba(255,255,255,0.08)",
            borderRadius: 28,
            padding: "14px 16px 18px",
            margin: "0 auto",
            boxShadow: "0 24px 50px -28px rgba(0,0,0,0.8)",
          }}
        >
          {/* AI / Upload mode */}
          <div
            style={{
              display: "flex",
              gap: 4,
              padding: 4,
              borderRadius: 999,
              background: "rgba(255,255,255,0.05)",
              marginBottom: 16,
            }}
          >
            <button type="button" style={modeTab(beatMode === "ai")} onClick={() => setBeatMode("ai")}>
              AP beat
            </button>
            <button type="button" style={modeTab(beatMode === "upload")} onClick={() => setBeatMode("upload")}>
              Upload
            </button>
            {canUseBeatCreator ? (
              <button type="button" style={modeTab(beatMode === "create")} onClick={() => setBeatMode("create")}>
                Beat creator
              </button>
            ) : null}
          </div>

          {beatMode === "ai" ? (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.8, color: "#8E92A0", textTransform: "uppercase", marginBottom: 8 }}>
                1 · Describe it
              </div>
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                placeholder="Late-night drive, warm keys, slow 808s…"
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  minHeight: 92,
                  borderRadius: 20,
                  border: "1px solid rgba(255,255,255,0.10)",
                  background: "rgba(0,0,0,0.25)",
                  color: "#F5F6FA",
                  padding: "14px 16px",
                  fontSize: 16,
                  fontFamily: "inherit",
                  resize: "none",
                  lineHeight: 1.45,
                  outline: "none",
                }}
              />
              {!prompt.trim() && (
                <div style={{ display: "flex", gap: 6, overflowX: "auto", marginTop: 10, scrollbarWidth: "none" }}>
                  {[
                    "Moody Afrobeats with log drums",
                    "Dreamy R&B, soft guitar",
                    "Hard trap, dark piano",
                    "Lo-fi study beat, vinyl crackle",
                  ].map((idea) => (
                    <button key={idea} type="button" style={chip(false)} onClick={() => setPrompt(idea)}>
                      {idea}
                    </button>
                  ))}
                </div>
              )}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, margin: "20px 0 8px" }}>
                <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.8, color: "#8E92A0", textTransform: "uppercase" }}>
                  2 · Shape the sound
                </div>
                {beatQuota && !beatQuota.isPaid && (
                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <span style={{ fontSize: 11, fontWeight: 650, color: beatQuota.remaining > 0 ? C.brass : C.textMuted }}>
                      {beatQuota.remaining} of {beatQuota.freeLimit} free beats left
                    </span>
                    {beatQuota.bonusBeats > 0 && (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          color: "#1A1208",
                          background: C.brass,
                          borderRadius: 999,
                          padding: "2px 7px",
                        }}
                      >
                        +{beatQuota.bonusBeats} bonus
                      </span>
                    )}
                  </div>
                )}
              </div>
              {/* Selection summary — tap a value to jump to its controls */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {(
                  [
                    ["sound", genre],
                    ...(genreSecondary ? ([["sound", `+ ${genreSecondary}`]] as const) : []),
                    ["vibe", mood],
                    ["vibe", energy],
                    ["vibe", `${tempo} BPM`],
                    ["length", `${beatDurationSec}s`],
                    ...(musicKey ? ([["style", musicKey]] as const) : []),
                    ...(referenceStyle ? ([["style", referenceStyle]] as const) : []),
                  ] as const
                ).map(([panel, label], i) => (
                  <button
                    key={`${panel}-${i}`}
                    type="button"
                    onClick={() => setCreatePanel(panel)}
                    style={{
                      minHeight: 40,
                      padding: "6px 11px",
                      borderRadius: 999,
                      border: "1px solid rgba(255,255,255,0.10)",
                      background: createPanel === panel ? "rgba(255,255,255,0.10)" : "transparent",
                      color: "#F5F6FA",
                      fontSize: 12,
                      fontWeight: 550,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Compact tabs */}
              <div
                style={{
                  display: "flex",
                  marginTop: 12,
                  padding: 4,
                  gap: 2,
                  borderRadius: 999,
                  background: "rgba(255,255,255,0.04)",
                }}
              >
                {(
                  [
                    ["sound", "Sound"],
                    ["vibe", "Vibe"],
                    ["style", "Style"],
                    ["length", "Length"],
                  ] as const
                ).map(([id, label]) => (
                  <button key={id} type="button" style={panelTab(createPanel === id)} onClick={() => setCreatePanel(id)}>
                    {label}
                  </button>
                ))}
              </div>

              {/* Tuning presets: saved locally, plus a one-tap randomizer */}
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5, marginTop: 10 }}>
                <span style={{ fontSize: 10.5, fontWeight: 600, color: C.textFaint, letterSpacing: 0.5, textTransform: "uppercase" }}>
                  Presets
                </span>
                {tuningPresets.map((p) => (
                  <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                    <button
                      type="button"
                      style={{ ...chip(false), padding: "5px 10px", fontSize: 11 }}
                      onClick={() => applyTuning(p.tuning)}
                      title={tuningSummary(p.tuning) || p.name}
                    >
                      {p.name}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete preset ${p.name}`}
                      onClick={() => deletePreset(p.id)}
                      style={{
                        border: "none",
                        background: "transparent",
                        color: C.textFaint,
                        cursor: "pointer",
                        fontSize: 12,
                        padding: "0 2px",
                        fontFamily: "inherit",
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {presetSaving ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <input
                      type="text"
                      value={presetName}
                      maxLength={32}
                      autoFocus
                      onChange={(e) => setPresetName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") savePreset();
                        if (e.key === "Escape") { setPresetSaving(false); setPresetName(""); }
                      }}
                      placeholder="Preset name"
                      style={{ ...textField, width: 150, padding: "5px 8px" }}
                    />
                    <button type="button" style={{ ...chip(true), padding: "5px 10px", fontSize: 11 }} onClick={savePreset}>
                      Save
                    </button>
                    <button
                      type="button"
                      style={{ ...chip(false), padding: "5px 8px", fontSize: 11 }}
                      onClick={() => { setPresetSaving(false); setPresetName(""); }}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    style={{ ...chip(false), padding: "5px 10px", fontSize: 11 }}
                    onClick={() => setPresetSaving(true)}
                  >
                    + Save current
                  </button>
                )}
                <button
                  type="button"
                  style={{ ...chip(false), padding: "5px 10px", fontSize: 11, marginLeft: "auto" }}
                  onClick={surpriseMe}
                >
                  ✦ Surprise me
                </button>
              </div>

              <div style={{ marginTop: 12, minHeight: 120 }}>
                {createPanel === "sound" && (
                  <>
                    <div style={fieldLabel()}>
                      Primary genre
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 76, overflowY: "auto" }}>
                      {GENRES.map((g) => (
                        <button
                          key={g}
                          type="button"
                          style={chip(genre === g)}
                          onClick={() => {
                            setGenre(g);
                            if (genreSecondary === g) setGenreSecondary("");
                          }}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Blend with (optional)
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 62, overflowY: "auto" }}>
                      <button
                        type="button"
                        style={chip(!genreSecondary)}
                        onClick={() => setGenreSecondary("")}
                      >
                        None
                      </button>
                      {GENRES.filter((g) => g !== genre).map((g) => (
                        <button
                          key={g}
                          type="button"
                          style={chip(genreSecondary === g)}
                          onClick={() => setGenreSecondary(genreSecondary === g ? "" : g)}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                    {genreSecondary && (
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 11, color: C.textFaint }}>
                          {genre} {genreBlend}% · {genreSecondary} {100 - genreBlend}%
                        </div>
                        <input
                          type="range"
                          min={10}
                          max={90}
                          step={10}
                          value={genreBlend}
                          onChange={(e) => setGenreBlend(Number(e.target.value))}
                          aria-label="Genre blend"
                          style={{ width: "100%", accentColor: C.brass }}
                        />
                      </div>
                    )}
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Instrumentation
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 72, overflowY: "auto" }}>
                      {INSTRUMENTATION.map((ins) => (
                        <button key={ins} type="button" style={chip(instrumentation === ins)} onClick={() => setInstrumentation(ins)}>
                          {ins}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                {createPanel === "vibe" && (
                  <>
                    <div style={fieldLabel()}>
                      Mood
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 72, overflowY: "auto" }}>
                      {MOODS.map((m) => (
                        <button key={m} type="button" style={chip(mood === m)} onClick={() => setMood(m)}>
                          {m}
                        </button>
                      ))}
                    </div>
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Energy
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      {ENERGIES.map((e) => (
                        <button key={e} type="button" style={chip(energy === e)} onClick={() => setEnergy(e)}>
                          {e}
                        </button>
                      ))}
                    </div>
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Tempo · {tempo} BPM
                    </div>
                    <input
                      type="range"
                      min={60}
                      max={160}
                      value={tempo}
                      onChange={(e) => setTempo(Number(e.target.value))}
                      aria-label="Tempo"
                      style={{ width: "100%", accentColor: C.brass }}
                    />
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Groove / feel
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      <button type="button" style={chip(!groove)} onClick={() => setGroove("")}>Auto</button>
                      {GROOVES.map((g) => (
                        <button
                          key={g}
                          type="button"
                          style={chip(groove === g)}
                          onClick={() => setGroove(groove === g ? "" : g)}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Drum density
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      <button type="button" style={chip(!drumDensity)} onClick={() => setDrumDensity("")}>Auto</button>
                      {DENSITIES.map((d) => (
                        <button
                          key={d}
                          type="button"
                          style={chip(drumDensity === d)}
                          onClick={() => setDrumDensity(drumDensity === d ? "" : d)}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Brightness
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      <button type="button" style={chip(!brightness)} onClick={() => setBrightness("")}>Auto</button>
                      {BRIGHTNESSES.map((b) => (
                        <button
                          key={b}
                          type="button"
                          style={chip(brightness === b)}
                          onClick={() => setBrightness(brightness === b ? "" : b)}
                        >
                          {b}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                {createPanel === "style" && (
                  <>
                    <div style={fieldLabel()}>
                      Reference feel
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 88, overflowY: "auto" }}>
                      {STYLE_PRESETS.map((s) => (
                        <button
                          key={s}
                          type="button"
                          style={chip(referenceStyle === s)}
                          onClick={() => setReferenceStyle(referenceStyle === s ? "" : s)}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      value={referenceStyle}
                      onChange={(e) => setReferenceStyle(e.target.value)}
                      placeholder="Or type any artist / era / vibe"
                      style={{ ...textField, marginTop: 10 }}
                    />
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Key
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 62, overflowY: "auto" }}>
                      <button type="button" style={chip(!musicKey)} onClick={() => setMusicKey("")}>Any</button>
                      {KEYS.map((k) => (
                        <button
                          key={k}
                          type="button"
                          style={chip(musicKey === k)}
                          onClick={() => setMusicKey(musicKey === k ? "" : k)}
                        >
                          {k}
                        </button>
                      ))}
                    </div>
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Structure
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      <button type="button" style={chip(!structure)} onClick={() => setStructure("")}>Auto</button>
                      {STRUCTURE_PRESETS.map((s, i) => (
                        <button
                          key={i}
                          type="button"
                          style={chip(structure === s)}
                          onClick={() => setStructure(structure === s ? "" : s)}
                        >
                          {["Classic song", "Hook-first", "Drop / club", "Continuous loop"][i]}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      value={structure}
                      onChange={(e) => setStructure(e.target.value)}
                      placeholder="Or describe your own arrangement"
                      style={{ ...textField, marginTop: 8 }}
                    />
                    <div style={fieldLabel({ margin: "12px 0 6px" })}>
                      Avoid
                    </div>
                    <input
                      type="text"
                      value={avoid}
                      onChange={(e) => setAvoid(e.target.value)}
                      placeholder="e.g. no guitars, less hi-hats, no brass"
                      style={textField}
                    />
                  </>
                )}

                {createPanel === "length" && (
                  <>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: C.textFaint, letterSpacing: 0.5, marginBottom: 8, textTransform: "uppercase" }}>
                      Duration · {beatDurationSec}s
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
                      {LENGTH_PRESETS.map((s) => {
                        const freeLocked = !isPaidPlan && !(FREE_LENGTH_PRESETS as readonly number[]).includes(s);
                        return (
                        <button
                          key={s}
                          type="button"
                          style={{
                            ...chip(beatDurationSec === s && !freeLocked),
                            opacity: freeLocked ? 0.45 : 1,
                            cursor: freeLocked ? "not-allowed" : "pointer",
                          }}
                          title={freeLocked ? "Longer beats unlock when you subscribe or finish a song." : undefined}
                          onClick={() => {
                            if (freeLocked) {
                              setError("Longer beats unlock when you subscribe or finish a song.");
                              return;
                            }
                            setBeatDurationSec(s);
                          }}
                        >
                          {s}s{freeLocked ? " 🔒" : ""}
                        </button>
                        );
                      })}
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={(isPaidPlan ? 240 : FREE_MAX_SEC)}
                      step={5}
                      value={beatDurationSec}
                      onChange={(e) => setBeatDurationSec(Number(e.target.value))}
                      aria-label="Beat length"
                      style={{ width: "100%", accentColor: C.brass }}
                    />
                    <div style={{ marginTop: 8, fontSize: 11.5, color: C.textFaint, lineHeight: 1.4 }}>
                      {isPaidPlan ? (
                        <>
                          <span style={{ color: C.brass }}>Included in your plan</span>
                          {" · "}No AP Credits are charged for beats
                        </>
                      ) : beatDurationSec <= FREE_MAX_SEC ? (
                        <>
                          <span style={{ color: C.brass }}>Free allowance · up to {FREE_MAX_SEC}s</span>
                          {" · "}
                          Then {beatCreditCost} AP Credits per beat
                          {" · "}AP covers {beatQuota?.freeLimit ?? FREE_GEN_COUNT} free generations
                          {beatQuota?.bonusBeats ? ` (incl. +${beatQuota.bonusBeats} bonus)` : ""}
                        </>
                      ) : (
                        <>
                          Above free {FREE_MAX_SEC}s — shorten or pay with credits ·{" "}
                          {beatCreditCost} AP Credits
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            </>
          ) : beatMode === "upload" ? (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "8px 0" }}>
              <input
                ref={fileRef}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setBeatFile(f);
                }}
              />
              <button
                type="button"
                style={{
                  padding: "8px 14px",
                  borderRadius: 10,
                  border: `1px solid ${C.border}`,
                  background: C.bgDeep,
                  color: C.text,
                  fontWeight: 550,
                  fontSize: 12.5,
                  cursor: "pointer",
                  fontFamily: "inherit",
                }}
                onClick={() => fileRef.current?.click()}
              >
                {beatFile ? "Change file" : "Choose file"}
              </button>
              <span style={{ fontSize: 12.5, color: C.textMuted, overflow: "hidden", textOverflow: "ellipsis" }}>
                {beatFile ? beatFile.name : "WAV, MP3, M4A…"}
              </span>
            </div>
          ) : (
            <div
              style={{
                padding: "14px 12px",
                borderRadius: 14,
                border: `1px solid ${C.border}`,
                background: C.bgDeep,
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 14, color: C.text, marginBottom: 6 }}>
                Make the beat yourself
              </div>
              <p style={{ margin: "0 0 12px", fontSize: 13, color: C.textMuted, lineHeight: 1.45 }}>
                Open Beat Studio — play keys, record a short MIDI pattern, save it with the project.
                Works alongside AP-generated and uploaded beats.
              </p>
              <div style={{ fontSize: 12.5, color: C.textFaint, lineHeight: 1.5 }}>
                Virtual instrument · Record & play · Optional quantize
              </div>
            </div>
          )}

          {limitMessage && (
            <div
              style={{
                marginTop: 12,
                padding: "10px 12px",
                borderRadius: 12,
                border: `1px solid ${C.brass || "#E7A961"}`,
                background: "rgba(231,169,97,0.08)",
                fontSize: 12.5,
                lineHeight: 1.4,
                color: C.text,
              }}
            >
              <div style={{ fontWeight: 650, marginBottom: 4 }}>Beat limit</div>
              <div style={{ color: C.textMuted || C.text, marginBottom: 8 }}>{limitMessage}</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => void openBeatCreditGate(limitMessage)}
                  style={{ ...chip(false), borderColor: C.brass, color: C.brass, fontWeight: 650 }}
                >
                  Pay with credits
                </button>
                <button type="button" onClick={() => router.push("/app?tab=library")} style={{ ...chip(false), fontWeight: 650 }}>
                  Finish current song
                </button>
                <button type="button" onClick={openCreditsPaywall} style={{ ...chip(true), fontWeight: 650 }}>
                  Buy credits
                </button>
              </div>
            </div>
          )}
          {error && (
            <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 10, background: "rgba(255,107,107,0.1)", color: "#ffb4b4", fontSize: 12.5 }}>
              {error}
            </div>
          )}

          {beatMode === "ai" ? (
            <div
              style={{
                marginTop: 12,
                padding: "10px 12px",
                borderRadius: 12,
                border: `1px solid ${C.brassLine || C.brass}`,
                background: "rgba(231,169,97,0.08)",
                fontSize: 12,
                lineHeight: 1.45,
                color: C.textMuted,
              }}
            >
              <div style={{ fontWeight: 700, color: C.brass, marginBottom: 4, fontSize: 11, letterSpacing: 0.04, textTransform: "uppercase" }}>
                {isPaidPlan ? "Plan beats" : "Beat credits"}
              </div>
              {isPaidPlan ? (
                <>
                  AI beats are included in your plan — no AP Credits are charged.
                  {" "}Listening in Studio is free. Downloads require an unlocked session or song.
                </>
              ) : (
                <>
                  You get <strong style={{ color: C.text }}>{FREE_GEN_COUNT} free beat</strong> (up to{" "}
                  <strong style={{ color: C.text }}>90 seconds</strong>).
                  {" "}Listening in Studio is free. Additional beats cost{" "}
                  <strong style={{ color: C.text }}>{beatCreditCost} AP Credits</strong> each —{" "}
                  {CREDITS_PER_USD} credits = $1. Downloads require an unlocked session or song.
                  <div style={{ marginTop: 6, color: C.text }}>
                    Your balance:{" "}
                    <strong>
                      {creditBalance != null ? `${creditBalance.toLocaleString()} credits` : "—"}
                    </strong>
                    {beatDurationSec <= FREE_MAX_SEC
                      ? " — this beat is free if your one-time allowance is unused."
                      : ` — this ${beatDurationSec}s beat uses ${beatCreditCost} credits.`}
                  </div>
                </>
              )}
            </div>
          ) : beatMode === "upload" ? (
            <div
              style={{
                marginTop: 12,
                padding: "10px 12px",
                borderRadius: 12,
                border: `1px solid ${C.border}`,
                background: "rgba(255,255,255,0.04)",
                fontSize: 12,
                lineHeight: 1.45,
                color: C.textMuted,
              }}
            >
              <div style={{ fontWeight: 700, color: C.text, marginBottom: 4, fontSize: 11, letterSpacing: 0.04, textTransform: "uppercase" }}>
                Your own beat
              </div>
              Uploaded beats are yours: no AP generation and no beat charge. AP analyses the tempo so you can plan and record over it.
            </div>
          ) : null}

          <div className="ap-studio-cta-bar">
          <button
            type="button"
            style={{
              width: "100%",
              minHeight: 52,
              padding: "11px 16px",
              borderRadius: 999,
              border: "none",
              background: "linear-gradient(180deg, #FFB089, #E7A961)",
              color: "#1A1208",
              fontWeight: 750,
              fontSize: 15,
              boxShadow: "0 12px 28px -12px rgba(231,169,97,0.5)",
              cursor: "pointer",
              fontFamily: "inherit",
              opacity: creating || (beatMode === "upload" && !beatFile) ? 0.55 : 1,
            }}
            disabled={creating || (beatMode === "upload" && !beatFile)}
            onClick={() => {
              if (beatMode === "create") void openBeatCreator();
              else void createAndGenerate();
            }}
          >
            {creating
              ? beatMode === "upload"
                ? "Uploading & analyzing…"
                : beatMode === "create"
                  ? "Opening Beat Studio…"
                  : "Generating your beat…"
              : beatMode === "upload"
                ? "Upload & preview beat"
                : beatMode === "create"
                  ? "Open Beat Studio"
                  : `Create beat \u00b7 ${
                      isPaidPlan
                        ? "included in your plan"
                        : beatDurationSec > FREE_MAX_SEC
                          ? `${beatCreditCost} credits`
                          : beatQuota && !beatQuota.isPaid && beatQuota.remaining > 0
                            ? "free beat"
                            : beatQuota && !beatQuota.isPaid
                              ? `${beatCreditCost} credits`
                              : "free to start"
                    }`}
          </button>
          </div>
        </div>

        {readyBeat && !creating && beatMode !== readyBeat.source && (
          <button
            type="button"
            onClick={() => setBeatMode(readyBeat.source === "upload" ? "upload" : "ai")}
            style={{
              marginTop: 16,
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "10px 12px",
              borderRadius: 12,
              border: `1px solid ${C.border}`,
              background: "rgba(255,255,255,0.03)",
              color: C.textMuted,
              fontSize: 12.5,
              fontFamily: "inherit",
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {readyBeat.source === "upload" ? "Your uploaded beat" : "Your AP beat"}{" "}
              <strong style={{ color: C.text }}>{readyBeat.title}</strong> is saved
            </span>
            <span style={{ color: C.brass, fontWeight: 650, flexShrink: 0 }}>
              {readyBeat.source === "upload" ? "Back to Upload" : "Back to AP beat"}
            </span>
          </button>
        )}
        {readyBeat && (creating || beatMode === readyBeat.source) && (
          <div
            style={{
              marginTop: 20,
              width: "100%",
              padding: 16,
              borderRadius: 16,
              border: `1px solid ${C.brassLine || C.brass}`,
              background: C.surface,
              boxSizing: "border-box",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 1, color: C.brass, textTransform: "uppercase" }}>
                Your beat is ready
              </div>
              {readyBeat.source === "ai" ? (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    letterSpacing: 0.06,
                    padding: "3px 8px",
                    borderRadius: 999,
                    background: "rgba(231,169,97,0.18)",
                    color: C.brass,
                    border: `1px solid ${C.brassLine || C.brass}`,
                  }}
                  title="Generated by AP"
                >
                  AP
                </span>
              ) : (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    padding: "3px 8px",
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.06)",
                    color: C.textMuted,
                    border: `1px solid ${C.border}`,
                  }}
                >
                  Uploaded
                </span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <BeatPlayButton
                isPlaying={playingId === readyBeat.projectId}
                loading={loadingPlayId === readyBeat.projectId}
                onClick={() => void togglePlayBeat(readyBeat.projectId)}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontWeight: 700,
                    fontSize: 15,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {readyBeat.title}
                </div>
                <div style={{ fontSize: 12, color: C.textMuted, marginTop: 2 }}>
                  {[readyBeat.genre, readyBeat.mood].filter(Boolean).join(" · ") || "Instrumental"}
                  {playingId === readyBeat.projectId ? " · Playing" : " · Tap play to listen"}
                </div>
              </div>
            </div>
            <BeatPreviewTransport
              active={playingId === readyBeat.projectId}
              currentTime={currentTime}
              duration={duration}
              onSeek={seek}
              onSkip={skip}
            />

            {readyBeat.source === "ai" ? (
              <BeatStemsPanel projectId={readyBeat.projectId} />
            ) : null}

            {readyBeat.source === "upload" ? (
            <div style={{ marginTop: 18 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 650,
                    color: C.brass,
                    padding: "3px 9px",
                    borderRadius: 999,
                    background: "rgba(231,169,97,0.12)",
                    border: "1px solid rgba(231,169,97,0.22)",
                  }}
                >
                  Your instrumental
                </span>
              </div>
              <div style={{ fontSize: 16, fontWeight: 700, color: C.text, margin: "10px 0 2px" }}>
                How do you want to record?
              </div>
              <p style={{ margin: "0 0 12px", fontSize: 12.5, color: C.textMuted, lineHeight: 1.45 }}>
                Pick a starting point. You can change sections later.
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {([
                  {
                    key: "ai",
                    title: "Let AP plan it",
                    sub: "AP listens to your beat and builds a recording plan",
                    tag: "Recommended",
                    icon: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z",
                    primary: true,
                  },
                  {
                    key: "scratch",
                    title: "Build from scratch",
                    sub: "Choose your own sections and what to record",
                    tag: null,
                    icon: "M4 6h16M4 12h10M4 18h6",
                    primary: false,
                  },
                ] as const).map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => router.push(`/app/studio/${readyBeat.projectId}?plan=${o.key}`)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      width: "100%",
                      padding: "13px 14px",
                      borderRadius: 16,
                      border: o.primary ? "1px solid rgba(231,169,97,0.45)" : `1px solid ${C.border}`,
                      background: o.primary
                        ? "linear-gradient(180deg, rgba(231,169,97,0.14), rgba(231,169,97,0.05))"
                        : "rgba(255,255,255,0.03)",
                      boxShadow: o.primary ? "0 8px 24px rgba(231,169,97,0.08)" : "none",
                      color: C.text,
                      cursor: "pointer",
                      fontFamily: "inherit",
                      textAlign: "left",
                    }}
                  >
                    <span
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: 12,
                        flexShrink: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: o.primary ? `linear-gradient(180deg, #FFB089, ${C.brass})` : "rgba(255,255,255,0.06)",
                        color: o.primary ? "#1A1208" : C.textMuted,
                      }}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={o.icon} />
                      </svg>
                    </span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 700 }}>
                        {o.title}
                        {o.tag ? (
                          <span style={{ fontSize: 10, fontWeight: 700, color: C.brass, letterSpacing: "0.02em" }}>{o.tag}</span>
                        ) : null}
                      </span>
                      <span style={{ display: "block", fontSize: 12, fontWeight: 500, color: C.textMuted, marginTop: 2, lineHeight: 1.35 }}>
                        {o.sub}
                      </span>
                    </span>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={o.primary ? C.brass : C.textMuted} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </button>
                ))}
              </div>
            </div>
            ) : (
            <div
              style={{
                marginTop: 14,
                padding: 12,
                borderRadius: 12,
                border: `1px solid ${C.border}`,
                background: "rgba(0,0,0,0.2)",
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700, color: C.brass, letterSpacing: 0.04, marginBottom: 8 }}>
                AI EDIT SECTION{isPaidPlan ? "" : " · Artist / Band / Label"}
              </div>
              {!isPaidPlan && (
                <p style={{ margin: "0 0 8px", fontSize: 12, color: C.textMuted, lineHeight: 1.4 }}>
                  Section reworks are on paid plans. Keep this beat, or subscribe to edit intro / verse / chorus.
                </p>
              )}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                {(["intro", "verse", "chorus", "bridge", "outro"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setTweakSection(s)}
                    style={{
                      ...chip(tweakSection === s),
                      textTransform: "capitalize",
                      fontSize: 11,
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <input
                value={tweakPrompt}
                onChange={(e) => setTweakPrompt(e.target.value)}
                placeholder="e.g. bigger drums, softer keys, more space for vocals"
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: `1px solid ${C.border}`,
                  background: C.bgDeep || "transparent",
                  color: C.text,
                  fontSize: 16,
                  fontFamily: "inherit",
                  marginBottom: 8,
                }}
              />
              <button
                type="button"
                disabled={tweaking || (isPaidPlan && !tweakPrompt.trim())}
                onClick={() => {
                  if (!isPaidPlan) {
                    // Open subscription paywall (not a dead-end profile redirect only)
                    if (readyBeat?.projectId) {
                      setPaywallForCredits(false);
                      setSubscribePaywallProjectId(readyBeat.projectId);
                      setSubscribePaywallOpen(true);
                    } else {
                      setEditGateModal(true);
                    }
                    return;
                  }
                  void tweakReadyBeat();
                }}
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: `linear-gradient(180deg, #FFB089, ${C.brass})`,
                  color: "#1A1208",
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: tweaking ? "wait" : "pointer",
                  fontFamily: "inherit",
                  opacity: tweaking || (isPaidPlan && !tweakPrompt.trim()) ? 0.55 : 1,
                }}
              >
                {tweaking
                  ? "Reworking section…"
                  : isPaidPlan
                    ? `Rework ${tweakSection} with AI`
                    : "Unlock section editing"}
              </button>
            </div>


            )}

            {beatVersions.length > 1 && versionsProjectId === readyBeat.projectId && (
              <div style={{ marginTop: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: C.brass, letterSpacing: 0.04, marginBottom: 8 }}>
                  BEAT VERSIONS — pick the one you want
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {beatVersions.map((v) => (
                    <div
                      key={v.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "8px 10px",
                        borderRadius: 10,
                        border: `1px solid ${v.is_active ? C.brass : C.border}`,
                        background: v.is_active ? "rgba(231,169,97,0.1)" : "transparent",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 650, color: C.text }}>{v.label}</div>
                        <div style={{ fontSize: 11, color: C.textMuted }}>
                          {v.is_active ? "Active for Booth / Console" : "Tap Use to make active"}
                        </div>
                        {v.tuning && tuningSummary(v.tuning) && (
                          <div style={{ fontSize: 10.5, color: C.textFaint, marginTop: 2 }}>
                            {tuningSummary(v.tuning)}
                          </div>
                        )}
                      </div>
                      {v.tuning && (
                        <button
                          type="button"
                          style={{ ...chip(false), padding: "5px 9px", fontSize: 10.5 }}
                          onClick={() => {
                            applyTuning(v.tuning!);
                            setError(null);
                          }}
                          title="Load this version's tuning into the beat controls"
                        >
                          Use settings
                        </button>
                      )}
                      {!v.is_active && (
                        <button
                          type="button"
                          disabled={selectingBeatId === v.id}
                          onClick={() => void selectBeatVersion(readyBeat.projectId, v.id)}
                          style={{
                            ...chip(false),
                            borderColor: C.brass,
                            color: C.brass,
                            fontWeight: 700,
                            fontSize: 11,
                          }}
                        >
                          {selectingBeatId === v.id ? "…" : "Use"}
                        </button>
                      )}
                      {v.is_active && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: C.brass }}>Active</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => router.push(`/app/studio/${readyBeat.projectId}`)}
                  style={{
                    flex: 1,
                    padding: "13px 14px",
                    borderRadius: 14,
                    border: "none",
                    background: `linear-gradient(180deg, #FFB089, ${C.brass})`,
                    color: "#1A1208",
                    fontWeight: 700,
                    fontSize: 14,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  Open Booth
                </button>
                <button
                  type="button"
                  onClick={() => router.push(`/app/console/${readyBeat.projectId}`)}
                  style={{
                    flex: 1,
                    padding: "13px 14px",
                    borderRadius: 14,
                    border: `1px solid ${C.border}`,
                    background: "rgba(255,255,255,0.04)",
                    color: C.text,
                    fontWeight: 650,
                    fontSize: 14,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  Open Console
                </button>
              </div>
              <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 6 }}>
                {[
                  {
                    label: "Download",
                    icon: "M12 4v11M7 10l5 5 5-5M5 20h14",
                    onClick: () => void downloadBeat(readyBeat.projectId, readyBeat.title),
                  },
                  {
                    label: "Create another",
                    icon: "M12 5v14M5 12h14",
                    onClick: () => {
                      setReadyBeat(null);
                      stopIfPlaying(readyBeat.projectId);
                    },
                  },
                ].map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    onClick={a.onClick}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "8px 12px",
                      borderRadius: 999,
                      border: "none",
                      background: "transparent",
                      color: C.textMuted,
                      fontWeight: 600,
                      fontSize: 12.5,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={a.icon} />
                    </svg>
                    {a.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

      {editGateModal && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 92,
            background: "rgba(0,0,0,0.72)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
          onClick={() => setEditGateModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 420,
              borderRadius: "18px 18px 0 0",
              background: C.surface || "#16140f",
              border: `1px solid ${C.border}`,
              padding: "18px 16px 28px",
              color: C.text,
            }}
          >
            <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 8 }}>AI beat editing</div>
            <p style={{ margin: "0 0 14px", fontSize: 13, lineHeight: 1.5, color: C.textMuted }}>
              Reworking intro, verse, chorus, and other sections is included on{" "}
              <strong style={{ color: C.text }}>Artist</strong> and{" "}
              <strong style={{ color: C.text }}>Band</strong>. You can keep the single unedited beat you already generated and continue to record.
            </p>
            <button
              type="button"
              onClick={() => {
                setEditGateModal(false);
                if (readyBeat?.projectId) {
                  setPaywallForCredits(false);
                  setSubscribePaywallProjectId(readyBeat.projectId);
                  setSubscribePaywallOpen(true);
                } else {
                  router.push("/app?tab=profile");
                }
              }}
              style={{
                width: "100%",
                padding: "12px 14px",
                borderRadius: 12,
                border: "none",
                background: `linear-gradient(180deg, #FFB089, ${C.brass})`,
                color: "#1A1208",
                fontWeight: 700,
                fontSize: 14,
                cursor: "pointer",
                fontFamily: "inherit",
                marginBottom: 8,
              }}
            >
              View subscription plans
            </button>
            <button
              type="button"
              onClick={() => {
                setEditGateModal(false);
                setTweakPrompt("");
              }}
              style={{
                width: "100%",
                padding: "12px 14px",
                borderRadius: 12,
                border: `1px solid ${C.brass}`,
                background: "transparent",
                color: C.brass,
                fontWeight: 700,
                fontSize: 14,
                cursor: "pointer",
                fontFamily: "inherit",
                marginBottom: 8,
              }}
            >
              Keep this beat unedited
            </button>
            <button
              type="button"
              onClick={() => setEditGateModal(false)}
              style={{
                width: "100%",
                padding: "12px 14px",
                borderRadius: 12,
                border: `1px solid ${C.border}`,
                background: "transparent",
                color: C.textMuted,
                fontWeight: 600,
                fontSize: 14,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}


      {subscribePaywallOpen ? (
        <ApPaywall
          open={subscribePaywallOpen}
          onClose={() => {
            setSubscribePaywallOpen(false);
            setSubscribePaywallProjectId(null);
            setPaywallForCredits(false);
          }}
          showSessionUnlock={!paywallForCredits}
          creditBalance={creditBalance}
          projectId={subscribePaywallProjectId}
          songTitle={readyBeat?.title || "Your song"}
          onUnlocked={() => {
            setSubscribePaywallOpen(false);
            setSubscribePaywallProjectId(null);
            setPaywallForCredits(false);
            // Refresh plan flags after checkout return
            try {
              window.location.reload();
            } catch {
              /* ignore */
            }
          }}
          colors={{
            text: C.text,
            textMuted: C.textMuted,
            surface: C.surface || "#16140f",
            border: C.border,
            accent: C.brass,
            bg: C.bg,
          }}
        />
      ) : null}


      {beatPay && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 95,
            background: "rgba(0,0,0,0.72)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
          onClick={() => !beatPayBusy && setBeatPay(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 420,
              borderRadius: "18px 18px 0 0",
              background: C.surface || "#16140f",
              border: `1px solid ${C.border}`,
              padding: "18px 16px 28px",
              color: C.text,
            }}
          >
            <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 8 }}>
              Download this beat
            </div>
            <p style={{ margin: "0 0 12px", fontSize: 13, lineHeight: 1.5, color: C.textMuted }}>
              Pay for this beat to download the file. This unlocks the beat only — you can still produce the full song later.
            </p>
            <div
              style={{
                margin: "0 0 14px",
                padding: "12px 14px",
                borderRadius: 12,
                border: `1px solid ${C.brass}`,
                background: "rgba(231,169,97,0.1)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: C.brass, marginBottom: 4 }}>
                Beat price
              </div>
              <div style={{ fontSize: 22, fontWeight: 800, color: C.text }}>
                {beatPay.currency === "NGN" && beatPay.chargeMajor ? `₦${beatPay.chargeMajor.toLocaleString()}` : `$${beatPay.amountUsd.toFixed(2)}`}
              </div>
            </div>
            <button
              type="button"
              disabled={beatPayBusy}
              onClick={() => void startBeatCheckout()}
              style={{
                width: "100%",
                padding: "12px 14px",
                borderRadius: 12,
                border: "none",
                background: `linear-gradient(180deg, #FFB089, ${C.brass})`,
                color: "#1A1208",
                fontWeight: 700,
                fontSize: 14,
                cursor: beatPayBusy ? "wait" : "pointer",
                fontFamily: "inherit",
                marginBottom: 8,
                opacity: beatPayBusy ? 0.7 : 1,
              }}
            >
              {beatPayBusy ? "Starting payment…" : `Pay $${beatPay.amountUsd.toFixed(2)}`}
            </button>
            <button
              type="button"
              disabled={beatPayBusy}
              onClick={() => setBeatPay(null)}
              style={{
                width: "100%",
                padding: "10px 14px",
                borderRadius: 12,
                border: `1px solid ${C.border}`,
                background: "transparent",
                color: C.textMuted,
                fontWeight: 600,
                fontSize: 13,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {creditGate && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 90,
            background: "rgba(0,0,0,0.72)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
          onClick={() => setCreditGate(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 420,
              borderRadius: "18px 18px 0 0",
              background: C.surface || "#16140f",
              border: `1px solid ${C.border}`,
              padding: "18px 16px 28px",
              color: C.text,
            }}
          >
            <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 8 }}>Beat credits</div>
            <p style={{ margin: "0 0 12px", fontSize: 13, lineHeight: 1.5, color: C.textMuted }}>
              {creditGate.message}
            </p>
            <div
              style={{
                margin: "0 0 14px",
                padding: "12px 14px",
                borderRadius: 12,
                border: `1px solid ${C.brass}`,
                background: "rgba(231,169,97,0.1)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: C.brass, marginBottom: 4 }}>
                Beat cost
              </div>
              <div style={{ fontSize: 22, fontWeight: 800, color: C.text }}>
                {creditGate.creditCost} AP Credits
              </div>
              <div style={{ fontSize: 12, color: C.textMuted, marginTop: 4, lineHeight: 1.4 }}>
                Your balance:{" "}
                <strong style={{ color: C.text }}>
                  {creditGate.balance != null
                    ? `${creditGate.balance.toLocaleString()} credits`
                    : "—"}
                </strong>
                {" · "}
                {CREDITS_PER_USD} credits = $1. Charged now, refunded automatically if
                generation fails.
              </div>
            </div>
            {creditGate.needsTopUp ? (
              <button
                type="button"
                onClick={() => {
                  setCreditGate(null);
                  openCreditsPaywall();
                }}
                style={{
                  width: "100%",
                  padding: "12px 14px",
                  borderRadius: 12,
                  border: "none",
                  background: `linear-gradient(180deg, #FFB089, ${C.brass})`,
                  color: "#1A1208",
                  fontWeight: 700,
                  fontSize: 14,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  marginBottom: 8,
                }}
              >
                Buy credits
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => {
                    setCreditGate(null);
                    setLimitMessage(null);
                    void createAndGenerate({
                      billable: true,
                      projectId: creditGate.projectId ?? undefined,
                    });
                  }}
                  style={{
                    width: "100%",
                    padding: "12px 14px",
                    borderRadius: 12,
                    border: "none",
                    background: `linear-gradient(180deg, #FFB089, ${C.brass})`,
                    color: "#1A1208",
                    fontWeight: 700,
                    fontSize: 14,
                    cursor: creating ? "wait" : "pointer",
                    fontFamily: "inherit",
                    marginBottom: 8,
                    opacity: creating ? 0.7 : 1,
                  }}
                >
                  {`Generate beat · ${creditGate.creditCost} credits`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreditGate(null);
                    openCreditsPaywall();
                  }}
                  style={{
                    width: "100%",
                    padding: "12px 14px",
                    borderRadius: 12,
                    border: `1px solid ${C.brass}`,
                    background: "transparent",
                    color: C.brass,
                    fontWeight: 700,
                    fontSize: 14,
                    cursor: "pointer",
                    fontFamily: "inherit",
                    marginBottom: 8,
                  }}
                >
                  Buy more credits
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setCreditGate(null)}
              style={{
                width: "100%",
                padding: "12px 14px",
                borderRadius: 12,
                border: `1px solid ${C.border}`,
                background: "transparent",
                color: C.textMuted,
                fontWeight: 600,
                fontSize: 14,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      </div>
    </AppShell>
  );
}

export default function StudioPage() {
  return (
    <Suspense
      fallback={<ApLoader label="Loading Studio" />}
    >
      <StudioPageInner />
    </Suspense>
  );
}
