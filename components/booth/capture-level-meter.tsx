"use client";

import { useEffect, useRef, useState } from "react";
import {
  LEVEL_GREEN_ZONE_DBFS,
  levelZone,
  levelZoneLabel,
  meterFraction,
} from "@/lib/audio/capture-gate";

/**
 * Live mic level meter for Booth (capture gate). Time-domain peak in dBFS
 * with a marked green zone (−12…−6): sing the loudest line so peaks land in
 * the green. Peak-hold decays slowly so the artist can glance after a note.
 * Display only — never touches the recorded stream.
 */
export function CaptureLevelMeter({ stream }: { stream: MediaStream | null }) {
  const [peakDb, setPeakDb] = useState(-Infinity);
  const [holdDb, setHoldDb] = useState(-Infinity);
  const holdRef = useRef(-Infinity);
  const lastPaintRef = useRef(0);

  useEffect(() => {
    holdRef.current = -Infinity;
    setPeakDb(-Infinity);
    setHoldDb(-Infinity);
    if (!stream) return;
    let cancelled = false;
    let raf = 0;
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    let src: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    try {
      src = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      src.connect(analyser);
    } catch {
      void ctx.close().catch(() => undefined);
      return;
    }
    const data = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (cancelled || !analyser) return;
      analyser.getFloatTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i++) {
        const a = Math.abs(data[i]);
        if (a > peak) peak = a;
      }
      const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
      // Peak-hold with slow decay (~6 dB/s at 60 fps).
      holdRef.current = Math.max(db, holdRef.current - 0.1);
      const now = performance.now();
      if (now - lastPaintRef.current >= 66) {
        lastPaintRef.current = now;
        setPeakDb(db);
        setHoldDb(holdRef.current);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      try {
        src?.disconnect();
        analyser?.disconnect();
        void ctx.close();
      } catch {
        /* ignore */
      }
    };
  }, [stream]);

  const zone = levelZone(holdDb);
  const greenLeft = meterFraction(LEVEL_GREEN_ZONE_DBFS.min) * 100;
  const greenWidth =
    (meterFraction(LEVEL_GREEN_ZONE_DBFS.max) - meterFraction(LEVEL_GREEN_ZONE_DBFS.min)) * 100;
  const fill = meterFraction(peakDb) * 100;
  const holdLeft = meterFraction(holdDb) * 100;
  const zoneColor =
    zone === "green" ? "#7ee0a1" : zone === "hot" ? "#ffb35c" : zone === "clip" ? "#ff6b6b" : "rgba(255,255,255,.55)";

  return (
    <div className="bx-meter" role="meter" aria-label={`Mic level ${levelZoneLabel(zone)}`}>
      <div className="bx-meter-head">
        <span>Mic level</span>
        <span style={{ color: zoneColor }}>{stream ? levelZoneLabel(zone) : "Waiting for mic…"}</span>
      </div>
      <div className="bx-meter-track" aria-hidden>
        <span
          className="bx-meter-green"
          style={{ left: `${greenLeft}%`, width: `${greenWidth}%` }}
        />
        <span className="bx-meter-fill" style={{ width: `${fill}%`, background: zoneColor }} />
        {Number.isFinite(holdDb) ? (
          <span className="bx-meter-hold" style={{ left: `${holdLeft}%` }} />
        ) : null}
      </div>
      <div className="bx-meter-scale" aria-hidden>
        <span style={{ left: `${meterFraction(-24) * 100}%` }}>−24</span>
        <span style={{ left: `${greenLeft}%` }}>−12</span>
        <span style={{ left: `${meterFraction(-6) * 100}%` }}>−6</span>
        <span style={{ left: "100%" }}>0</span>
      </div>
      <p className="bx-meter-tip">
        Sing your loudest line — peaks should land in the green (−12 to −6).
      </p>
    </div>
  );
}
