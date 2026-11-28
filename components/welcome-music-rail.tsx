"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  FALLBACK_SHOWCASE_TRACKS,
  type ShowcaseTrack,
} from "@/lib/welcome-showcase-tracks";

const START_HREF = "/auth?mode=signup&next=/onboarding";
/** Marketing previews only — full tracks stay in the app after signup. */
const PREVIEW_MAX_SEC = 30;


/** Stable pseudo-random bar heights per track so each cover has its own waveform. */
function waveBars(seed: string, n = 32): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const r = ((h >>> 0) % 1000) / 1000;
    const env = 0.55 + 0.45 * Math.sin((i / (n - 1)) * Math.PI);
    out.push(Math.max(0.16, Math.min(1, (0.35 + r * 0.65) * env)));
  }
  return out;
}

/** "AP · Afrobeats" -> "Afrobeats" */
function genreOf(t: ShowcaseTrack): string {
  const parts = t.artist.split("·").map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : "AP beat";
}

/**
 * Suno-style horizontal listening rail for the welcome page.
 * Single shared Audio element; one track plays at a time.
 */
export function WelcomeMusicRail() {
  const [tracks, setTracks] = useState<ShowcaseTrack[]>(() => FALLBACK_SHOWCASE_TRACKS.filter((x) => x.kind === "beat"));
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  /** 0..1 progress through the 30s preview of the playing track */
  const [progress, setProgress] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/public/showcase", { cache: "no-store" });
        if (!res.ok) return;
        const j = await res.json();
        if (!cancelled && Array.isArray(j.tracks) && j.tracks.length) {
          setTracks(((j.tracks as ShowcaseTrack[]) || []).filter((x) => x.kind === "beat"));
        }
      } catch {
        /* keep fallbacks */
      }
    })();
    return () => {
      cancelled = true;
      try {
        audioRef.current?.pause();
      } catch {
        /* */
      }
    };
  }, []);

  const ensureAudio = useCallback(() => {
    if (!audioRef.current) {
      const a = new Audio();
      a.preload = "metadata";
      a.addEventListener("ended", () => {
        setPlayingId(null);
        setProgress(0);
      });
      a.addEventListener("error", () => {
        setPlayingId(null);
        setLoadingId(null);
      });
      a.addEventListener("timeupdate", () => {
        setProgress(Math.min(1, a.currentTime / PREVIEW_MAX_SEC));
        if (a.currentTime >= PREVIEW_MAX_SEC) {
          setProgress(0);
          a.pause();
          a.currentTime = 0;
          setPlayingId(null);
        }
      });
      audioRef.current = a;
    }
    return audioRef.current;
  }, []);

  const toggle = useCallback(
    async (track: ShowcaseTrack) => {
      const a = ensureAudio();
      try {
        if (playingId === track.id && !a.paused) {
          a.pause();
          setPlayingId(null);
          return;
        }
        setLoadingId(track.id);
        if (a.src !== track.audioUrl) {
          a.src = track.audioUrl;
          a.currentTime = 0;
          setProgress(0);
        }
        await a.play();
        setPlayingId(track.id);
      } catch (e) {
        console.warn("[welcome-rail] play failed", e);
        setPlayingId(null);
      } finally {
        setLoadingId(null);
      }
    },
    [ensureAudio, playingId]
  );

  function scrollBy(dir: -1 | 1) {
    const el = railRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.min(340, el.clientWidth * 0.8), behavior: "smooth" });
  }

  return (
    <section className="listen-section" id="listen" aria-label="Listen to Studio">
      <div className="listen-head">
        <h2 className="listen-title">Mind-blowing session quality</h2>
        <p className="listen-sub">Hear AP beats — tap play, swipe for more.</p>
      </div>

      <div className="listen-rail-wrap">
        <button
          type="button"
          className="listen-arrow listen-arrow-left"
          aria-label="Scroll left"
          onClick={() => scrollBy(-1)}
        >
          ‹
        </button>
        <div className="listen-rail" ref={railRef}>
          {tracks.map((t) => {
            const isPlaying = playingId === t.id;
            const isLoading = loadingId === t.id;
            return (
              <article
                key={t.id}
                className={`listen-card${isPlaying ? " is-playing" : ""}`}
                style={{ ["--c1" as string]: t.cover[0], ["--c2" as string]: t.cover[1] } as React.CSSProperties}
              >
                <button
                  type="button"
                  className="listen-cover"
                  onClick={() => void toggle(t)}
                  aria-label={isPlaying ? `Pause ${t.title}` : `Play ${t.title}`}
                  aria-pressed={isPlaying}
                >
                  {t.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={t.imageUrl} alt="" className="listen-cover-img" />
                  ) : (
                    <span className="listen-art" aria-hidden>
                      <span className="listen-art-glow" />
                      <span className="listen-art-diamond" />
                    </span>
                  )}
                  <span className="listen-tag" aria-hidden>
                    <span className="listen-tag-mark" />
                    {isPlaying ? "Playing" : t.playsLabel || "AP beat"}
                  </span>
                  <span className="listen-wave" aria-hidden>
                    {waveBars(t.id).map((h, i) => (
                      <i
                        key={i}
                        style={{
                          ["--h" as string]: h,
                          ["--d" as string]: `${(i % 8) * -0.11}s`,
                          opacity: isPlaying && i / 32 <= progress ? 1 : undefined,
                        } as React.CSSProperties}
                        className={isPlaying && i / 32 <= progress ? "past" : undefined}
                      />
                    ))}
                  </span>
                  <span className={`listen-play${isPlaying ? " on" : ""}${isLoading ? " loading" : ""}`} aria-hidden>
                    {isLoading ? (
                      <span className="listen-spin" />
                    ) : isPlaying ? (
                      <svg width="16" height="16" viewBox="0 0 16 16"><rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" /><rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" /></svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 2.5v11a.8.8 0 0 0 1.2.7l9-5.5a.8.8 0 0 0 0-1.4l-9-5.5A.8.8 0 0 0 4 2.5z" fill="currentColor" /></svg>
                    )}
                  </span>
                  <span className="listen-progress" aria-hidden>
                    <span style={{ transform: `scaleX(${isPlaying ? progress : 0})` }} />
                  </span>
                </button>
                <div className="listen-meta">
                  <div className="listen-track-title" title={t.title}>
                    {t.title}
                  </div>
                  <div className="listen-track-artist">
                    <span className="listen-genre">{genreOf(t)}</span>
                    <span className="listen-dot" aria-hidden>·</span>
                    <span>{isPlaying ? `0:${String(Math.floor(progress * PREVIEW_MAX_SEC)).padStart(2, "0")} / 0:30` : "30s preview"}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        <button
          type="button"
          className="listen-arrow listen-arrow-right"
          aria-label="Scroll right"
          onClick={() => scrollBy(1)}
        >
          ›
        </button>
      </div>

      <div className="listen-cta-row">
        <Link href={START_HREF} className="primary listen-cta">
          Create your beat
        </Link>
        <p className="listen-footnote">Free AP beats · Record your voice in Studio</p>
      </div>
    </section>
  );
}
