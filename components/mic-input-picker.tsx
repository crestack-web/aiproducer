"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTheme } from "@/lib/theme";
import {
  normalizeOutputDevices,
  preferHeadphonesFromNormalized,
  preferPhoneSpeakerFromNormalized,
  type NormalizedOutputDevice,
} from "@/lib/audio/output-devices";

export type MicDevice = {
  deviceId: string;
  label: string;
};

type Props = {
  /** Controlled selected deviceId (empty = browser default) */
  selectedDeviceId: string;
  onSelect: (deviceId: string) => void;
  /** Hide during active recording */
  disabled?: boolean;
  compact?: boolean;
  /** Console: no card, heading or tips — just the choices */
  minimal?: boolean;
};

/**
 * Mobile-friendly mic discovery + selection + level test.
 * Labels come only from MediaDevices after permission.
 */
export function MicInputPicker({ selectedDeviceId, onSelect, disabled, compact, minimal }: Props) {
  const { colors: C } = useTheme();
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [perm, setPerm] = useState<"unknown" | "granted" | "denied" | "prompt">("unknown");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [testLabel, setTestLabel] = useState<string | null>(null);
  const testStreamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const stopTest = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    testStreamRef.current?.getTracks().forEach((t) => t.stop());
    testStreamRef.current = null;
    try {
      void audioCtxRef.current?.close();
    } catch {
      /* ignore */
    }
    audioCtxRef.current = null;
    setTesting(false);
    setLevel(0);
  }, []);

  const listDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setError("This browser cannot list microphones");
      return;
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs = all
        .filter((d) => d.kind === "audioinput")
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label?.trim() || `Microphone ${i + 1}`,
        }));
      setDevices(inputs);

      // If current selection vanished, fall back to phone/built-in mic (not headset)
      if (
        selectedDeviceId &&
        inputs.length > 0 &&
        !inputs.some((d) => d.deviceId === selectedDeviceId)
      ) {
        const fallback = preferBuiltInMicId(inputs);
        onSelect(fallback);
        setError("Selected mic disconnected — switched to phone mic");
      } else if (!selectedDeviceId && inputs.length > 0) {
        // Empty selection often becomes the EarPods mic on mobile — lock to phone mic
        const preferred = preferBuiltInMicId(inputs);
        if (preferred) onSelect(preferred);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not list microphones");
    }
  }, [selectedDeviceId, onSelect]);

  const ensurePermissionAndList = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      // Permission unlocks device labels on most mobile browsers
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 1 },
        },
      });
      stream.getTracks().forEach((t) => t.stop());
      setPerm("granted");
      await listDevices();
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setPerm("denied");
        setError("Microphone permission denied. Enable mic access in browser settings.");
      } else if (name === "NotFoundError") {
        setError("No microphone found on this device.");
      } else {
        setError(e instanceof Error ? e.message : "Could not access microphone");
      }
    } finally {
      setBusy(false);
    }
  }, [listDevices]);

  useEffect(() => {
    void listDevices();
    const onChange = () => {
      void listDevices();
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
      stopTest();
    };
  }, [listDevices, stopTest]);

  async function startTest() {
    stopTest();
    setError(null);
    setBusy(true);
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: micAudioConstraints(selectedDeviceId),
        });
      } catch {
        // Device may have disappeared — fall back to default
        stream = await navigator.mediaDevices.getUserMedia({
          audio: micAudioConstraints(""),
        });
        onSelect("");
        setError("Selected mic unavailable — testing default microphone");
      }
      testStreamRef.current = stream;
      setPerm("granted");
      await listDevices();

      const track = stream.getAudioTracks()[0];
      setTestLabel(track?.label || devices.find((d) => d.deviceId === selectedDeviceId)?.label || "Microphone");

      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      setTesting(true);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length / 255;
        setLevel(Math.min(1, avg * 2.2));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mic test failed");
      stopTest();
    } finally {
      setBusy(false);
    }
  }

  const bars = 12;
  const filled = Math.round(level * bars);

  return (
    <div
      style={{
        marginTop: minimal ? 0 : compact ? 10 : 14,
        padding: minimal ? 0 : compact ? 12 : 14,
        borderRadius: 14,
        border: minimal ? "none" : `1px solid ${C.border}`,
        background: minimal ? "transparent" : C.surface,
      }}
    >
      {!minimal && (<>
      <div
        style={{
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: 0.6,
          color: C.brass,
          textTransform: "uppercase",
          marginBottom: 8,
        }}
      >
        Microphone
      </div>

      <p style={{ margin: "0 0 10px", fontSize: 12.5, color: C.textMuted, lineHeight: 1.4 }}>
        For the cleanest vocal, use headphones or earbuds while recording so the beat does not bleed
        into the mic.
      </p>
      </>)}

      {perm !== "granted" && devices.every((d) => !d.label || d.label.startsWith("Microphone ")) && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => void ensurePermissionAndList()}
          style={{
            width: "100%",
            minHeight: 44,
            borderRadius: 12,
            border: `1px solid ${C.border}`,
            background: C.inputFill,
            color: C.text,
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
            marginBottom: 10,
          }}
        >
          {busy ? "Requesting access…" : "Allow microphone access"}
        </button>
      )}

      {devices.length > 0 ? (
        <div role="radiogroup" aria-label="Microphone" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              minHeight: 44,
              padding: "8px 10px",
              borderRadius: 12,
              border: `1px solid ${!selectedDeviceId ? C.brass : C.border}`,
              background: !selectedDeviceId ? C.brassSoft : "transparent",
              cursor: disabled ? "default" : "pointer",
            }}
          >
            <input
              type="radio"
              name="studio-mic"
              checked={!selectedDeviceId}
              disabled={disabled}
              onChange={() => onSelect("")}
              style={{ width: 18, height: 18, accentColor: C.brass }}
            />
            <span style={{ fontSize: 14, color: C.text }}>Default microphone</span>
          </label>
          {devices.map((d) => (
            <label
              key={d.deviceId || d.label}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                minHeight: 44,
                padding: "8px 10px",
                borderRadius: 12,
                border: `1px solid ${selectedDeviceId === d.deviceId ? C.brass : C.border}`,
                background: selectedDeviceId === d.deviceId ? C.brassSoft : "transparent",
                cursor: disabled ? "default" : "pointer",
              }}
            >
              <input
                type="radio"
                name="studio-mic"
                checked={selectedDeviceId === d.deviceId}
                disabled={disabled}
                onChange={() => onSelect(d.deviceId)}
                style={{ width: 18, height: 18, accentColor: C.brass }}
              />
              <span style={{ fontSize: 14, color: C.text, lineHeight: 1.3 }}>{d.label}</span>
            </label>
          ))}
        </div>
      ) : (
        <p style={{ fontSize: 13, color: C.textMuted, margin: "0 0 8px" }}>
          {perm === "denied"
            ? "No microphones available (permission denied)."
            : "No microphones listed yet. Allow access to see device names."}
        </p>
      )}

      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => (testing ? stopTest() : void startTest())}
        style={{
          width: "100%",
          minHeight: 44,
          marginTop: 10,
          borderRadius: 12,
          border: `1px solid ${C.border}`,
          background: C.inputFill,
          color: C.text,
          fontSize: 14,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        {testing ? "Stop test" : "Test microphone"}
      </button>

      {testing && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 6 }}>
            Speak · {testLabel || "Microphone"}
          </div>
          <div
            style={{
              display: "flex",
              gap: 3,
              height: 28,
              alignItems: "flex-end",
            }}
            aria-label={`Input level ${Math.round(level * 100)} percent`}
          >
            {Array.from({ length: bars }).map((_, i) => (
              <div
                key={i}
                style={{
                  flex: 1,
                  height: `${30 + (i / bars) * 70}%`,
                  borderRadius: 2,
                  background: i < filled ? C.signal : C.border,
                }}
              />
            ))}
          </div>
        </div>
      )}

      {!minimal && (
      <p style={{ margin: "10px 0 0", fontSize: 11.5, color: C.textMuted, lineHeight: 1.4 }}>
        Best setup: keep EarPods / headphones plugged in for the beat, and pick the phone mic only if
        you want the built-in mic. We record raw (no call-style processing), so headphones are what
        keep the beat out of your take. Bluetooth can add latency.
      </p>
      )}

      {error && (
        <p role="alert" style={{ margin: "8px 0 0", fontSize: 12.5, color: C.danger, lineHeight: 1.35 }}>{error}</p>
      )}
    </div>
  );
}

/**
 * Build getUserMedia audio constraints for the selected device.
 *
 * Speaker output is independent (HTMLMediaElement.setSinkId on the beat element).
 * Mic constraints never set audiooutput — they only affect capture.
 *
 * Raw capture (capture gate): echoCancellation, noiseSuppression and
 * autoGainControl all off, mono — call-style processing ducks sustained
 * singing and pumps gain. Headphones, not AEC, keep the beat out.
 *
 * When the artist picks a specific mic, use `exact` so we do not silently
 * fall through to a weak headset mic while EarPods are connected.
 */
export function micAudioConstraints(deviceId: string): MediaTrackConstraints {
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

const HEADPHONE_RE = /head|ear.?pod|airpod|headset|lightning|usb|bluetooth|wired/i;
const BUILTIN_MIC_RE = /iphone|ipad|android|phone|built.?in|internal|default/i;

/** True when a label looks like wired/BT headphones or headset. */
export function looksLikeHeadphones(label: string): boolean {
  return HEADPHONE_RE.test(label || "");
}

/** True when a label looks like the device built-in mic. */
export function looksLikeBuiltInMic(label: string): boolean {
  return BUILTIN_MIC_RE.test(label || "");
}

export type SpeakerDevice = {
  deviceId: string;
  label: string;
  groupId?: string;
  isHeadphones?: boolean;
  isDefaultAlias?: boolean;
};

/** Prefer phone/built-in mic — never auto-pick EarPods headset mic. */
export function preferBuiltInMicId(devices: MicDevice[]): string {
  const notHeadset = devices.filter((d) => !looksLikeHeadphones(d.label));
  const builtin =
    notHeadset.find((d) => looksLikeBuiltInMic(d.label)) ||
    notHeadset.find((d) => /microphone|mic/i.test(d.label) && !/headset|headphone|ear.?pod|airpod|bluetooth/i.test(d.label)) ||
    notHeadset[0];
  return builtin?.deviceId || "";
}

/** Prefer phone loudspeaker among audio outputs (not headphones). */
export function preferPhoneSpeakerId(devices: SpeakerDevice[]): string {
  const normalized = normalizeOutputDevices(
    devices.map((d) => ({
      deviceId: d.deviceId,
      label: d.label,
      groupId: d.groupId,
      kind: "audiooutput",
    }))
  );
  return preferPhoneSpeakerFromNormalized(normalized);
}

/**
 * Route an HTMLMediaElement to a headphone-like output when the browser supports
 * setSinkId (Chromium/Android). No-op on iOS Safari (unsupported).
 * Does not change the microphone — only where the beat/monitor plays.
 *
 * requested vs actual: we only report routed:true after setSinkId resolves.
 * If the platform cannot apply the sink, we return routed:false and do not
 * claim the route changed.
 */
export function canSelectAudioOutput(): boolean {
  if (typeof HTMLMediaElement === "undefined") return false;
  return typeof (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown }).setSinkId === "function";
}

/**
 * Apply a specific output sink, or auto-prefer headphones when sinkId is empty.
 * Uses normalizeOutputDevices so semantic ids (__headphones__/__speaker__) map
 * onto the same clean list the picker shows.
 */
export async function routePlaybackToPreferredOutput(
  el: HTMLMediaElement | null | undefined,
  preferredSinkId?: string
): Promise<{ routed: boolean; sinkId?: string; label?: string; unsupported?: boolean }> {
  if (!el) return { routed: false };
  const setSinkId = (
    el as HTMLMediaElement & {
      setSinkId?: (id: string) => Promise<void>;
    }
  ).setSinkId;
  // iOS Safari: setSinkId missing — system Control Center owns routing.
  if (typeof setSinkId !== "function") return { routed: false, unsupported: true };
  if (!navigator.mediaDevices?.enumerateDevices) return { routed: false, unsupported: true };

  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    const normalized = normalizeOutputDevices(
      all
        .filter((d) => d.kind === "audiooutput")
        .map((d) => ({
          deviceId: d.deviceId,
          label: d.label || "",
          groupId: d.groupId,
          kind: d.kind,
        }))
    );

    let preferred: NormalizedOutputDevice | undefined;

    if (preferredSinkId === "__headphones__" || preferredSinkId === "" || preferredSinkId == null) {
      const hpId = preferHeadphonesFromNormalized(normalized);
      preferred =
        normalized.find((d) => d.deviceId === hpId) ||
        normalized.find((d) => d.isHeadphones) ||
        normalized.find((d) => d.isDefaultAlias) ||
        normalized[0];
    } else if (preferredSinkId === "__handset__") {
      // Prefer communications / receiver / earpiece-like sinks when the OS exposes them.
      // iOS Safari never reaches here (setSinkId missing). Chromium may expose "communications".
      preferred =
        normalized.find((d) => /communication|earpiece|receiver|handset|call/i.test(d.label)) ||
        normalized.find((d) => d.isDefaultAlias) ||
        normalized.find((d) => !d.isHeadphones) ||
        normalized[0];
    } else if (preferredSinkId === "__speaker__") {
      const phoneId = preferPhoneSpeakerFromNormalized(normalized);
      preferred =
        normalized.find((d) => d.deviceId === phoneId) ||
        normalized.find((d) => !d.isHeadphones) ||
        normalized[0];
    } else {
      preferred = normalized.find((d) => d.deviceId === preferredSinkId);
      // Selection may still be a raw id from an older session
      if (!preferred) {
        const raw = all.find((d) => d.kind === "audiooutput" && d.deviceId === preferredSinkId);
        if (raw) {
          preferred = {
            deviceId: raw.deviceId,
            label: raw.label || "Speaker",
            groupId: raw.groupId || "",
            isDefaultAlias: false,
            isHeadphones: looksLikeHeadphones(raw.label || ""),
          };
        }
      }
    }

    if (!preferred?.deviceId) {
      return { routed: false };
    }
    await setSinkId.call(el, preferred.deviceId);
    // Only claim success after setSinkId resolves without throwing
    return { routed: true, sinkId: preferred.deviceId, label: preferred.label };
  } catch {
    return { routed: false };
  }
}

type SpeakerProps = {
  selectedDeviceId: string;
  onSelect: (deviceId: string) => void;
  disabled?: boolean;
};

/**
 * Explicit speaker / headphone output picker (mirrors mic picker).
 *
 * Uses normalizeOutputDevices so each physical route appears once.
 * Does NOT mix audioinput devices. Does NOT append on devicechange —
 * each enumeration replaces the list with a fresh normalized snapshot.
 *
 * Requires HTMLMediaElement.setSinkId (Chrome/Android). On iOS Safari
 * setSinkId is missing: we show guidance and no fake selectable sinks.
 * Output selection never changes the microphone capture path.
 */
export function SpeakerOutputPicker({ selectedDeviceId, onSelect, disabled }: SpeakerProps) {
  const { colors: C } = useTheme();
  const [devices, setDevices] = useState<SpeakerDevice[]>([]);
  const [supported, setSupported] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const listOutputs = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setError("This browser cannot list speakers");
      setSupported(false);
      setDevices([]);
      return;
    }
    // iOS / browsers without setSinkId: do not invent selectable options
    if (!canSelectAudioOutput()) {
      setSupported(false);
      setDevices([]);
      return;
    }
    setSupported(true);
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      // Replace state — never append (devicechange must not accumulate duplicates)
      const normalized = normalizeOutputDevices(
        all
          .filter((d) => d.kind === "audiooutput")
          .map((d) => ({
            deviceId: d.deviceId,
            label: d.label || "",
            groupId: d.groupId,
            kind: d.kind,
          }))
      );
      const outs: SpeakerDevice[] = normalized.map((d) => ({
        deviceId: d.deviceId,
        label: d.label,
        groupId: d.groupId,
        isHeadphones: d.isHeadphones,
        isDefaultAlias: d.isDefaultAlias,
      }));
      setDevices(outs);

      if (
        selectedDeviceId &&
        selectedDeviceId !== "__headphones__" &&
        selectedDeviceId !== "__speaker__" &&
        outs.length > 0 &&
        !outs.some((d) => d.deviceId === selectedDeviceId)
      ) {
        onSelect("");
        setError("Selected speaker disconnected — using default output");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not list speakers");
    }
  }, [selectedDeviceId, onSelect]);

  // Labels for outputs often need a prior getUserMedia permission on mobile
  const ensureAndList = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 1 },
        },
        });
        stream.getTracks().forEach((t) => t.stop());
      }
      await listOutputs();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not access audio devices");
      await listOutputs();
    } finally {
      setBusy(false);
    }
  }, [listOutputs]);

  useEffect(() => {
    void listOutputs();
    const onChange = () => {
      void listOutputs();
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
    };
  }, [listOutputs]);

  const radio = (active: boolean): CSSProperties => ({
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "10px 12px",
    borderRadius: 12,
    border: `1px solid ${active ? C.brassLine || C.brass : C.border}`,
    background: active ? C.brassSoft : C.surface,
    cursor: disabled ? "default" : "pointer",
    opacity: disabled ? 0.6 : 1,
    width: "100%",
    textAlign: "left",
    fontFamily: "inherit",
  });

  const isSelected = (d: SpeakerDevice) => {
    if (selectedDeviceId === d.deviceId) return true;
    // Semantic shortcuts map onto normalized rows
    if (
      (selectedDeviceId === "__headphones__" || selectedDeviceId === "") &&
      d.isHeadphones &&
      d.deviceId === preferHeadphonesFromNormalized(
        devices.map((x) => ({
          deviceId: x.deviceId,
          label: x.label,
          groupId: x.groupId || "",
          isDefaultAlias: Boolean(x.isDefaultAlias),
          isHeadphones: Boolean(x.isHeadphones),
        }))
      )
    ) {
      return true;
    }
    if (
      selectedDeviceId === "__speaker__" &&
      !d.isHeadphones &&
      d.deviceId === preferPhoneSpeakerFromNormalized(
        devices.map((x) => ({
          deviceId: x.deviceId,
          label: x.label,
          groupId: x.groupId || "",
          isDefaultAlias: Boolean(x.isDefaultAlias),
          isHeadphones: Boolean(x.isHeadphones),
        }))
      )
    ) {
      return true;
    }
    return false;
  };

  return (
    <div style={{ marginTop: 12 }}>
      <div
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: C.textMuted,
          marginBottom: 8,
          letterSpacing: 0.04,
          textTransform: "uppercase",
        }}
      >
        Beat / monitor speaker
      </div>

      {/* Semantic routes — work even when setSinkId is unavailable (iOS) as preference + UX guidance */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 10 }}>
        {(
          [
            {
              id: "__handset__",
              title: "Phone handset (earpiece)",
              sub: "Best for phone mic — hold like a phone call",
            },
            {
              id: "__speaker__",
              title: "Phone speaker",
              sub: "Main loudspeaker — more bleed risk",
            },
            {
              id: "__headphones__",
              title: "Headphones / AirPods",
              sub: "No speaker duck — use system audio route",
            },
          ] as const
        ).map((opt) => {
          const active = selectedDeviceId === opt.id || (opt.id === "__headphones__" && selectedDeviceId === "");
          return (
            <button
              key={opt.id}
              type="button"
              disabled={disabled}
              onClick={() => onSelect(opt.id)}
              style={radio(active)}
            >
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 999,
                  border: `2px solid ${active ? C.brass : C.border}`,
                  background: active ? C.brass : "transparent",
                  flexShrink: 0,
                }}
              />
              <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                <span style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{opt.title}</span>
                <span style={{ fontSize: 12, color: C.textMuted }}>{opt.sub}</span>
              </span>
            </button>
          );
        })}
      </div>

      {!supported && (
        <p style={{ margin: "0 0 8px", fontSize: 12.5, color: C.textMuted, lineHeight: 1.4 }}>
          This browser cannot pick a speaker in-page (common on iPhone Safari). System Control Center
          owns the audio route. For phone mic recording, prefer Handset mode below and hold the phone
          like a call (earpiece to ear, bottom mic clear).
        </p>
      )}

      {supported && devices.length === 0 && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => void ensureAndList()}
          style={{
            ...radio(false),
            justifyContent: "center",
            color: C.text,
            fontWeight: 600,
            fontSize: 14,
          }}
        >
          {busy ? "Listing speakers…" : "Show available speakers"}
        </button>
      )}

      {supported && devices.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {devices.map((d) => (
            <button
              key={d.deviceId || d.label}
              type="button"
              disabled={disabled}
              onClick={() => onSelect(d.deviceId)}
              style={radio(isSelected(d))}
            >
              <span style={{ fontSize: 14, color: C.text, lineHeight: 1.3 }}>
                {d.label}
                {d.isHeadphones ? " · headphones" : ""}
              </span>
            </button>
          ))}
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => void ensureAndList()}
            style={{
              ...radio(false),
              justifyContent: "center",
              fontWeight: 600,
              fontSize: 13,
              color: C.textMuted,
            }}
          >
            {busy ? "Listing…" : "Refresh speaker list"}
          </button>
        </div>
      )}

      <p style={{ margin: "8px 0 0", fontSize: 11.5, color: C.textMuted, lineHeight: 1.4 }}>
        Choose headphones so the beat plays in your ears — not the phone speaker — while you
        record with the mic above. Output does not change the microphone.
      </p>
      {error && (
        <p style={{ margin: "6px 0 0", fontSize: 12.5, color: C.danger, lineHeight: 1.35 }}>{error}</p>
      )}
    </div>
  );
}

/**
 * Open mic stream with preferred device; fall back to default if exact fails.
 */
export async function openMicStream(
  preferredDeviceId: string
): Promise<{
  stream: MediaStream;
  usedDeviceId: string;
  usedLabel: string;
  fellBack: boolean;
}> {
  const fromTrack = (stream: MediaStream, fellBack: boolean) => {
    const track = stream.getAudioTracks()[0];
    const settingsId = track?.getSettings?.().deviceId || preferredDeviceId || "";
    const usedLabel = (track?.label || "").trim();
    return { stream, usedDeviceId: settingsId, usedLabel, fellBack };
  };

  // Resolve empty preference to built-in phone mic so EarPods don't steal the input
  let targetId = preferredDeviceId;
  if (!targetId && navigator.mediaDevices?.enumerateDevices) {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs = all
        .filter((d) => d.kind === "audioinput")
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label?.trim() || `Microphone ${i + 1}`,
        }));
      targetId = preferBuiltInMicId(inputs);
    } catch {
      /* ignore */
    }
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: micAudioConstraints(targetId),
    });
    return fromTrack(stream, false);
  } catch (e) {
    // exact device may fail if unplugged — try ideal, then browser default
    if (preferredDeviceId) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: { ideal: 1 },
            deviceId: { ideal: preferredDeviceId },
          },
        });
        return fromTrack(stream, true);
      } catch {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: micAudioConstraints(""),
        });
        return fromTrack(stream, true);
      }
    }
    throw e;
  }
}
