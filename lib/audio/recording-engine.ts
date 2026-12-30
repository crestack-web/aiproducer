/**
 * Mobile vocal RecordingEngine — LIVE PATH only (no beat mixing, no AP polish).
 *
 * LIVE vs OFFLINE fork:
 *   Live:  low-latency capture + monitoring + raw MediaRecorder blob
 *   Offline (after save): Restoration → Producer Mind → Fullness → Mix/Master
 *
 * INPUT (independent):
 *   Selected mic → getUserMedia → MediaStream → MediaRecorder
 *
 * OUTPUT (independent):
 *   Beat <audio> → setSinkId(headphones|speaker) → user ears
 *
 * The beat must never connect to MediaRecorder / MediaStreamDestination.
 * Never record a processed/AP-polished stream as the source of truth.
 * Target monitor latency ~10–15ms perceived; actual ceiling is the platform audio stack.
 *
 * @see docs/realtime-recording-pipeline.md
 * @see lib/audio/live-recording-path.ts
 */

import {
  assessRawMicSettings,
  type RawMicAssessment,
  type RawMicSettings as RawMicSettingsLike,
} from "@/lib/audio/capture-gate";

export type RecordingConstraintsMode = "music_headphones" | "music_speaker" | "speech_fallback";

/** Honest outcome of requested vs actual input routing */
export type RoutingStatus = "MATCHED" | "OS_OVERRIDE" | "FALLBACK" | "DEFAULT";

export type RecordingDeviceInfo = {
  /** What the user/app requested */
  requestedInputDeviceId: string;
  requestedInputLabel?: string;
  requestedOutputDeviceId: string;
  /** What the platform actually granted (from track settings / labels) */
  actualInputDeviceId: string;
  actualInputLabel: string;
  actualInputGroupId?: string;
  /** Output preference passed through (setSinkId is separate) */
  outputPreference: string;
  headphonesMonitoring: boolean;
  constraintsMode: RecordingConstraintsMode;
  echoCancellation: boolean;
  /** Browser-reported track setting when available */
  effectiveEchoCancellation: boolean | null;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  /** Browser-reported track settings when available (null = not reported) */
  effectiveNoiseSuppression: boolean | null;
  effectiveAutoGainControl: boolean | null;
  /** Capture-gate raw-mic verification: requested raw vs actually granted */
  rawMic: RawMicAssessment;
  sampleRate?: number;
  channelCount?: number;
  mimeType?: string;
  /** True when actual input differs from requested in a meaningful way */
  inputMismatch: boolean;
  /** MATCHED | OS_OVERRIDE | FALLBACK | DEFAULT */
  routingStatus: RoutingStatus;
  /** Human-readable reason when platform overrode input */
  routingNote: string | null;
  /** Legacy aliases used by existing UI */
  inputDeviceId: string;
  inputLabel: string;
};

export type OpenRecordingResult = {
  stream: MediaStream;
  /** Stream actually fed to MediaRecorder (may be gain-processed) */
  recordStream: MediaStream;
  info: RecordingDeviceInfo;
  fellBack: boolean;
  /** Tear down AudioContext gain graph if used */
  dispose: () => void;
};

const HEADPHONE_RE = /head|ear.?pod|airpod|headset|lightning|usb|bluetooth|wired/i;
const BUILTIN_MIC_RE = /iphone|ipad|android|phone|built.?in|internal|default/i;
const BT_MIC_RE = /airpod|bluetooth|headset|hands.?free|hfp|sco|ear.?pod/i;

export function looksLikeHeadphonesLabel(label: string): boolean {
  return HEADPHONE_RE.test(label || "");
}

export function looksLikeBuiltInMicLabel(label: string): boolean {
  return BUILTIN_MIC_RE.test(label || "");
}

export function looksLikeBluetoothOrHeadsetMic(label: string): boolean {
  return BT_MIC_RE.test(label || "");
}

export function preferBuiltInMicId(
  devices: { deviceId: string; label: string }[]
): string {
  const notHeadset = devices.filter((d) => !looksLikeHeadphonesLabel(d.label));
  const builtin =
    notHeadset.find((d) => looksLikeBuiltInMicLabel(d.label)) ||
    notHeadset.find(
      (d) =>
        /microphone|mic/i.test(d.label) &&
        !/headset|headphone|ear.?pod|airpod|bluetooth/i.test(d.label)
    ) ||
    notHeadset[0];
  return builtin?.deviceId || "";
}

function deviceWantsBuiltInMic(
  preferredId: string,
  devices: { deviceId: string; label: string }[]
): boolean {
  if (!preferredId) return true;
  const match = devices.find((d) => d.deviceId === preferredId);
  if (!match) return true;
  if (looksLikeBluetoothOrHeadsetMic(match.label)) return false;
  if (looksLikeHeadphonesLabel(match.label) && !looksLikeBuiltInMicLabel(match.label)) return false;
  return true;
}

/**
 * MUSIC recording constraints — always raw (capture gate, Move 1):
 * echoCancellation / noiseSuppression / autoGainControl false, mono.
 * Call-style processing ducks sustained singing and pumps gain, on speaker
 * monitoring too; beat bleed there is handled by the headphones prompt,
 * speaker ducking and the post-take bleed warning instead of AEC.
 * channelCount is {ideal: 1}, never exact: a stereo interface with the mic
 * on one input must not be forced onto its empty side — the PCM tap picks
 * the live channel and the MediaRecorder path downmixes to mono.
 * The mode is kept for diagnostics / duck policy only.
 */
export function buildMusicMicConstraints(
  deviceId: string,
  headphonesMonitoring: boolean
): MediaTrackConstraints {
  void headphonesMonitoring;
  const base: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 1 },
  };
  if (deviceId) {
    return { ...base, deviceId: { exact: deviceId } };
  }
  return base;
}

function isHeadphonesOutputPreference(pref: string): boolean {
  if (!pref || pref === "__headphones__") return true;
  if (pref === "__speaker__") return false;
  return looksLikeHeadphonesLabel(pref);
}

/**
 * Open mic for vocal recording. Never touches playback routing.
 * Input selection is independent of output preference.
 *
 * Architecture (unchanged):
 *   INPUT:  selected mic → getUserMedia → MediaRecorder  (vocal only)
 *   OUTPUT: beat <audio> → setSinkId                     (monitor only)
 * The beat must never enter MediaRecorder / MediaStreamDestination.
 *
 * Explicit selection prefers deviceId: { exact }, then ideal, then default.
 * OS overrides (e.g. Bluetooth) are reported as OS_OVERRIDE / FALLBACK — never
 * treated as a successful match to the UI selection.
 */

/**
 * Sum all input channels to mono for MediaRecorder.
 * USB interfaces often expose stereo (In 1 / In 2); forcing mono at getUserMedia
 * can pick the empty side. Downmixing after capture keeps the live mic signal.
 *
 * CRITICAL: MediaStreamDestination is silent while AudioContext is suspended.
 * We must await resume() before handing the stream to MediaRecorder — otherwise
 * external interfaces "connect" in the UI but record pure silence.
 */
async function createMonoDownmixStream(source: MediaStream): Promise<{
  stream: MediaStream;
  dispose: () => void;
}> {
  const track = source.getAudioTracks()[0];
  const settings = (track?.getSettings?.() || {}) as MediaTrackSettings;
  const reportedCh =
    typeof settings.channelCount === "number" && settings.channelCount > 0
      ? settings.channelCount
      : 0;

  // True mono built-in mics: skip Web Audio graph (avoids silent-context path entirely)
  if (reportedCh === 1) {
    return { stream: source, dispose: () => undefined };
  }

  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AC) {
    return { stream: source, dispose: () => undefined };
  }
  const ctx = new AC({ latencyHint: "interactive" });
  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
  } catch {
    /* continue — some browsers still deliver after first graph connection */
  }

  // If still suspended, MediaStreamDestination will be silent — fall back to raw mic
  if (ctx.state === "suspended") {
    try {
      void ctx.close();
    } catch {
      /* */
    }
    console.warn(
      "[recording-engine] AudioContext stayed suspended — recording raw mic stream (no downmix)"
    );
    return { stream: source, dispose: () => undefined };
  }

  const srcNode = ctx.createMediaStreamSource(source);
  const ch = Math.max(1, Math.min(8, reportedCh || srcNode.channelCount || 2));
  const splitter = ctx.createChannelSplitter(ch);
  const sum = ctx.createGain();
  // Average channels (unity for shared L/R). Summing + boosting identical stereo
  // channels added up to ~+7 dB and clipped loud singing. This stream is only the
  // MediaRecorder fallback / meter; the lossless PCM tap reads the raw stream.
  sum.gain.value = ch > 1 ? 1 / ch : 1;
  srcNode.connect(splitter);
  for (let i = 0; i < ch; i++) {
    const g = ctx.createGain();
    g.gain.value = 1;
    try {
      splitter.connect(g, i);
      g.connect(sum);
    } catch {
      /* channel may not exist on some drivers */
    }
  }
  const dest = ctx.createMediaStreamDestination();
  sum.connect(dest);

  // Ensure destination track is live before MediaRecorder attaches
  const outTrack = dest.stream.getAudioTracks()[0];
  if (outTrack && outTrack.enabled === false) {
    outTrack.enabled = true;
  }
  if (!outTrack || outTrack.readyState !== "live") {
    try {
      srcNode.disconnect();
      sum.disconnect();
      splitter.disconnect();
      void ctx.close();
    } catch {
      /* */
    }
    console.warn(
      "[recording-engine] Downmix destination not live — recording raw mic stream"
    );
    return { stream: source, dispose: () => undefined };
  }

  return {
    stream: dest.stream,
    dispose: () => {
      try {
        srcNode.disconnect();
        sum.disconnect();
        splitter.disconnect();
      } catch {
        /* ignore */
      }
      try {
        void ctx.close();
      } catch {
        /* ignore */
      }
    },
  };
}

function mediaErrorName(e: unknown): string {
  if (e instanceof DOMException) return e.name;
  if (e && typeof e === "object" && "name" in e) return String((e as { name: unknown }).name || "");
  return "";
}

/** User-facing mic open failures (desktop interfaces often surface as NotReadableError). */
export function formatMicOpenError(e: unknown): string {
  const name = mediaErrorName(e);
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Mic blocked — allow Microphone in browser settings, then try again.";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "Mic busy — close other audio apps or pick Default microphone.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone found.";
  }
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
    return "That mic isn’t available — pick another or use Default.";
  }
  if (name === "SecurityError") {
    return "Mic needs HTTPS.";
  }
  if (e instanceof Error && e.message) {
    const m = e.message.trim();
    return m.length > 100 ? m.slice(0, 97) + "…" : m;
  }
  return "Could not open the microphone.";
}

export async function openRecordingStream(opts: {
  preferredInputId: string;
  outputPreference?: string;
}): Promise<OpenRecordingResult> {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    throw new DOMException(
      "Microphone requires a secure page (HTTPS).",
      "SecurityError"
    );
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("This browser does not support microphone capture.");
  }

  const requestedInputDeviceId = opts.preferredInputId || "";
  const requestedOutputDeviceId = opts.outputPreference || "__headphones__";
  const headphonesMonitoring = isHeadphonesOutputPreference(requestedOutputDeviceId);
  const constraintsMode: RecordingConstraintsMode = headphonesMonitoring
    ? "music_headphones"
    : "music_speaker";

  const listInputs = async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return all
        .filter((d) => d.kind === "audioinput")
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label?.trim() || `Microphone ${i + 1}`,
        }));
    } catch {
      return [] as { deviceId: string; label: string }[];
    }
  };

  let inputs = await listInputs();

  // Desktop: if labels are blank, permission was never granted — unlock once with a default open
  // (then stop tracks) so the selected interface ID is valid for the next getUserMedia.
  const labelsMissing = inputs.length > 0 && inputs.every((d) => !d.label || /^Microphone \d+$/i.test(d.label));
  if (labelsMissing || (requestedInputDeviceId && !inputs.some((d) => d.deviceId === requestedInputDeviceId))) {
    try {
      const unlock = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 1 },
        },
      });
      unlock.getTracks().forEach((tr) => tr.stop());
      inputs = await listInputs();
    } catch (e) {
      // Real permission denial — don't hide it behind a generic device error
      if (
        mediaErrorName(e) === "NotAllowedError" ||
        mediaErrorName(e) === "PermissionDeniedError"
      ) {
        throw e;
      }
    }
  }

  const requestedLabel =
    inputs.find((d) => d.deviceId === requestedInputDeviceId)?.label || "";
  // Stale localStorage IDs (unplug/replug) are common on desktop interfaces
  const idStillPresent =
    !requestedInputDeviceId ||
    inputs.some((d) => d.deviceId === requestedInputDeviceId);
  const explicitSelection = Boolean(requestedInputDeviceId) && idStillPresent;
  const targetId = explicitSelection ? requestedInputDeviceId : "";

  const tryOpen = async (id: string, mode: "exact" | "ideal" | "default") => {
    const base = buildMusicMicConstraints(
      mode === "default" ? "" : mode === "exact" ? id : "",
      headphonesMonitoring
    );
    let constraints: MediaTrackConstraints = base;
    if (mode === "ideal" && id) {
      constraints = { ...base, deviceId: { ideal: id } };
    }
    return navigator.mediaDevices.getUserMedia({ audio: constraints });
  };

  let stream: MediaStream;
  let fellBack = false;
  let lastError: unknown = null;

  if (explicitSelection && targetId) {
    // Prefer exact deviceId so UI selection is not cosmetic (ideal allows OS default).
    // Interfaces may still fail exclusive-lock → then ideal → minimal → default.
    try {
      stream = await tryOpen(targetId, "exact");
    } catch (e1) {
      lastError = e1;
      try {
        stream = await tryOpen(targetId, "ideal");
      } catch (e2) {
        lastError = e2;
        try {
          // Minimal constraints — some USB interfaces reject AEC/NS flags
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: { exact: targetId },
            },
          });
        } catch (e2b) {
          lastError = e2b;
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: { deviceId: { ideal: targetId } },
            });
          } catch (e2c) {
            lastError = e2c;
            fellBack = true;
            try {
              stream = await tryOpen("", "default");
              fellBack = true;
            } catch (e3) {
              lastError = e3;
              try {
                stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                fellBack = true;
              } catch (e4) {
                throw lastError || e4;
              }
            }
          }
        }
      }
    }
  } else {
    try {
      stream = await tryOpen("", "default");
    } catch (e) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e2) {
        throw e;
      }
    }
  }

  let track = stream.getAudioTracks()[0];
  let settings = (track?.getSettings?.() || {}) as MediaTrackSettings;
  let inputLabel = (track?.label || "").trim();
  let inputDeviceId = settings.deviceId || targetId || "";

  // If we asked for a specific device and the browser opened another, re-lock with exact.
  // (Common when the first successful open used ideal constraints.)
  if (
    explicitSelection &&
    targetId &&
    settings.deviceId &&
    settings.deviceId !== targetId
  ) {
    try {
      stream.getTracks().forEach((tr) => tr.stop());
      stream = await tryOpen(targetId, "exact");
      track = stream.getAudioTracks()[0];
      settings = (track?.getSettings?.() || {}) as MediaTrackSettings;
      inputLabel = (track?.label || "").trim();
      inputDeviceId = settings.deviceId || targetId || "";
      fellBack = false;
    } catch (reLockErr) {
      lastError = reLockErr;
      // Previous stream was stopped — must open something usable
      try {
        stream = await tryOpen(targetId, "ideal");
        track = stream.getAudioTracks()[0];
        settings = (track?.getSettings?.() || {}) as MediaTrackSettings;
        inputLabel = (track?.label || "").trim();
        inputDeviceId = settings.deviceId || targetId || "";
      } catch {
        try {
          stream = await tryOpen("", "default");
          fellBack = true;
          track = stream.getAudioTracks()[0];
          settings = (track?.getSettings?.() || {}) as MediaTrackSettings;
          inputLabel = (track?.label || "").trim();
          inputDeviceId = settings.deviceId || "";
        } catch (eFinal) {
          throw lastError || eFinal;
        }
      }
    }
  }

  // Ensure live track before downmix / MediaRecorder
  if (track && track.readyState !== "live") {
    try {
      stream.getTracks().forEach((tr) => tr.stop());
    } catch {
      /* ignore */
    }
    throw new DOMException(
      "Microphone track is not live. Re-select the input and try again.",
      "NotReadableError"
    );
  }
  if (track && track.enabled === false) {
    track.enabled = true;
  }

  // —— Honest requested vs actual (no further getUserMedia fights) ——
  let inputMismatch = false;
  let routingStatus: RoutingStatus = explicitSelection ? "MATCHED" : "DEFAULT";
  let routingNote: string | null = null;

  const userWantedPhoneMic =
    explicitSelection && deviceWantsBuiltInMic(requestedInputDeviceId, inputs);
  const actualIsBtMic = looksLikeBluetoothOrHeadsetMic(inputLabel);
  const idMismatch =
    explicitSelection &&
    inputDeviceId &&
    requestedInputDeviceId !== inputDeviceId &&
    requestedInputDeviceId !== "default";

  if (userWantedPhoneMic && actualIsBtMic) {
    // Classic iOS/Bluetooth case: OS binds headset mic to BT audio route
    inputMismatch = true;
    routingStatus = "OS_OVERRIDE";
    routingNote =
      "Your device is using the AirPods/headset microphone because of the current Bluetooth audio route. " +
      "To use your phone microphone, disconnect AirPods or change the device’s audio route, " +
      "then select Phone Microphone and record again.";
  } else if (idMismatch || (explicitSelection && fellBack && actualIsBtMic)) {
    inputMismatch = true;
    routingStatus = fellBack ? "FALLBACK" : "OS_OVERRIDE";
    const wanted = requestedLabel || "selected microphone";
    const got = inputLabel || "another microphone";
    routingNote =
      `Requested “${wanted}” but the system activated “${got}”. ` +
      (actualIsBtMic
        ? "Bluetooth audio often forces the headset mic on mobile — disconnect AirPods to use the phone mic."
        : "Recording will use the microphone the system actually provided.");
  } else if (fellBack && explicitSelection) {
    routingStatus = "FALLBACK";
    inputMismatch = true;
    routingNote =
      requestedLabel && inputLabel && requestedLabel !== inputLabel
        ? `Could not lock “${requestedLabel}”; using “${inputLabel}”. Check interface gain / exclusive mode.`
        : `Could not lock the selected microphone; using “${inputLabel || "system default"}”.`;
  } else if (explicitSelection) {
    if (targetId && settings.deviceId && settings.deviceId !== targetId) {
      routingStatus = "OS_OVERRIDE";
      inputMismatch = true;
      routingNote =
        requestedLabel && inputLabel
          ? `Selected “${requestedLabel}” but the browser opened “${inputLabel}”. Re-select the interface or close other apps using it.`
          : "Selected microphone did not match the stream the browser opened.";
    } else {
      routingStatus = "MATCHED";
    }
  }

  // Downmix all channels → mono for MediaRecorder (interface In1/In2 safe).
  // Beat never enters this graph — only the mic MediaStream tracks.
  const downmix = await createMonoDownmixStream(stream);
  const recordStream = downmix.stream;

  // Verify the browser honoured the raw request; warn (never block) if not.
  const rawMic = assessRawMicSettings(settings as RawMicSettingsLike);
  if (rawMic.warning) {
    console.warn("[recording-engine] raw-mic check:", rawMic.warning);
  }

  const info: RecordingDeviceInfo = {
    requestedInputDeviceId,
    requestedInputLabel: requestedLabel || undefined,
    requestedOutputDeviceId,
    actualInputDeviceId: inputDeviceId,
    actualInputLabel: inputLabel,
    actualInputGroupId:
      typeof settings.groupId === "string" ? settings.groupId : undefined,
    outputPreference: requestedOutputDeviceId,
    headphonesMonitoring,
    constraintsMode,
    // Requested: always raw. Effective: what track.getSettings() reports.
    echoCancellation: false,
    effectiveEchoCancellation: rawMic.effective.echoCancellation,
    noiseSuppression: false,
    autoGainControl: false,
    effectiveNoiseSuppression: rawMic.effective.noiseSuppression,
    effectiveAutoGainControl: rawMic.effective.autoGainControl,
    rawMic,
    sampleRate: typeof settings.sampleRate === "number" ? settings.sampleRate : undefined,
    channelCount: typeof settings.channelCount === "number" ? settings.channelCount : 1,
    inputMismatch,
    routingStatus,
    routingNote,
    inputDeviceId,
    inputLabel,
  };

  try {
    sessionStorage.setItem(
      "studio_last_recording_device",
      JSON.stringify({
        ...info,
        browser: typeof navigator !== "undefined" ? navigator.userAgent : "",
        platform: typeof navigator !== "undefined" ? navigator.platform : "",
        at: Date.now(),
      })
    );
  } catch {
    /* ignore */
  }

  return {
    stream,
    recordStream,
    info,
    fellBack,
    dispose: () => {
      try {
        downmix.dispose();
      } catch {
        /* ignore */
      }
    },
  };
}

export function pickRecorderMime(): string {
  if (typeof MediaRecorder === "undefined") return "audio/webm";
  for (const t of [
    "audio/mp4",
    "audio/mp4;codecs=mp4a.40.2",
    "audio/webm;codecs=opus",
    "audio/webm",
  ]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "audio/webm";
}

export function createVocalRecorder(stream: MediaStream): {
  recorder: MediaRecorder;
  mimeType: string;
} {
  const mimeType = pickRecorderMime();
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType,
      audioBitsPerSecond: 256000,
    });
  } catch {
    recorder = new MediaRecorder(stream, { mimeType });
  }
  return { recorder, mimeType };
}

export function describeInputQualityWarning(info: RecordingDeviceInfo): string | null {
  if (info.routingNote) return info.routingNote;
  if (info.rawMic?.warning) return info.rawMic.warning;
  if (
    info.routingStatus === "OS_OVERRIDE" ||
    (info.inputMismatch && looksLikeBluetoothOrHeadsetMic(info.actualInputLabel || info.inputLabel))
  ) {
    return (
      info.routingNote ||
      "Your device is using the AirPods/headset microphone because of the current Bluetooth audio route. " +
        "To use your phone microphone, disconnect AirPods or change the device’s audio route."
    );
  }
  return null;
}

/** Developer diagnostics for a recording session (no secrets / no technical IDs in user UI). */
export function buildRecordingRouteDiagnostics(
  info: RecordingDeviceInfo,
  outputRoute?: {
    requestedOutputDeviceId?: string;
    requestedOutputLabel?: string;
    actualOutputDeviceId?: string;
    actualOutputLabel?: string;
    setSinkIdSupported?: boolean;
    routed?: boolean;
  }
): Record<string, unknown> {
  return {
    requestedInput: info.requestedInputLabel || info.requestedInputDeviceId || "(system default)",
    actualInput: info.actualInputLabel || info.inputLabel || "(unlabeled)",
    requestedInputDeviceId: info.requestedInputDeviceId || null,
    actualInputDeviceId: info.actualInputDeviceId || info.inputDeviceId || null,
    inputGroupId: info.actualInputGroupId || null,
    inputMismatch: info.inputMismatch,
    routingStatus: info.routingStatus,
    routingNote: info.routingNote,
    requestedOutput:
      outputRoute?.requestedOutputLabel ||
      outputRoute?.requestedOutputDeviceId ||
      info.requestedOutputDeviceId,
    actualOutput:
      outputRoute?.actualOutputLabel ||
      outputRoute?.actualOutputDeviceId ||
      "(system-managed)",
    outputControlSupported: outputRoute?.setSinkIdSupported ?? null,
    outputRouted: outputRoute?.routed ?? null,
    headphonesMonitoring: info.headphonesMonitoring,
    constraintsMode: info.constraintsMode,
    echoCancellation: info.echoCancellation,
    effectiveEchoCancellation: info.effectiveEchoCancellation,
    noiseSuppression: info.noiseSuppression,
    autoGainControl: info.autoGainControl,
    effectiveNoiseSuppression: info.effectiveNoiseSuppression,
    effectiveAutoGainControl: info.effectiveAutoGainControl,
    rawMic: info.rawMic
      ? {
          raw: info.rawMic.raw,
          unverified: info.rawMic.unverified,
          processingOn: info.rawMic.processingOn,
        }
      : null,
    sampleRate: info.sampleRate ?? null,
    channelCount: info.channelCount ?? null,
    /** Capture purity: MediaRecorder receives mic stream only; beat is separate <audio> */
    beatInMediaRecorder: false,
    browser: typeof navigator !== "undefined" ? navigator.userAgent : "",
    platform: typeof navigator !== "undefined" ? navigator.platform : "",
  };
}
