"use client";

/**
 * Welcome page motion demo — AP (Wave-style character) produces a song end to end.
 * Previous demos (create/edit/singing/mix/dashboard) remain in /public/welcome but are no longer shown.
 * Self-contained HTML stages served from /welcome/*.html
 */

import React, { useEffect, useRef, useState } from "react";

type MotionCardProps = {
  src: string;
  title: string;
  body: string;
  kicker: string;
  id: string;
  featured?: boolean;
  /** landscape stages (e.g. 16:9 edit graphic) */
  landscape?: boolean;
  /** postMessage play/pause to iframe when section enters/leaves view */
  withAudio?: boolean;
};

function MotionCard({
  src,
  title,
  body,
  kicker,
  id,
  featured,
  landscape,
  withAudio,
}: MotionCardProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight + 200 && rect.bottom > -100) {
      setInView(true);
    }
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting && e.intersectionRatio > 0.15);
        if (withAudio) {
          setInView(true);
          const win = iframeRef.current?.contentWindow;
          if (win) {
            win.postMessage(
              { type: "ap-singing", action: visible ? "play" : "pause" },
              "*"
            );
          }
          return;
        }
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      {
        rootMargin: withAudio ? "0px" : "200px 0px",
        threshold: withAudio ? [0, 0.15, 0.4] : 0.05,
      }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [withAudio]);

  // Re-send play once iframe finishes loading while already in view
  useEffect(() => {
    if (!withAudio || !loaded) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const visible = rect.top < window.innerHeight && rect.bottom > 0;
    if (visible) {
      win.postMessage({ type: "ap-singing", action: "play" }, "*");
    }
  }, [withAudio, loaded]);

  return (
    <article
      className={`motion-card${featured ? " motion-card-featured" : ""}${
        landscape ? " motion-card-landscape" : ""
      }`}
      id={id}
    >
      <div className="motion-copy">
        <p className="motion-kicker">{kicker}</p>
        <h3 className="motion-title">{title}</h3>
        <p className="motion-body">{body}</p>
      </div>
      <div
        ref={frameRef}
        className={["motion-frame", loaded ? "ready" : "", landscape ? "landscape" : ""]
          .filter(Boolean)
          .join(" ")}
      >
        {!loaded && <div className="motion-skeleton" aria-hidden />}
        {inView ? (
          <iframe
            ref={iframeRef}
            src={src}
            title={title}
            className="motion-iframe"
            onLoad={() => setLoaded(true)}
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
            allow="autoplay"
          />
        ) : null}
      </div>
    </article>
  );
}

export function WelcomeMotionSections() {
  return (
    <section className="motion-sections" aria-label="How AP produces your song">
      <div className="section-head motion-head">
        <p className="section-kicker">See it move</p>
        <h2>Meet AP, your producer</h2>
        <p>
          AP runs the studio: start with a beat, record with a simple plan, ask for changes in plain
          words, and AP produces the finished song.
        </p>
      </div>

      <MotionCard
        id="motion-ap"
        featured
        landscape
        src="/welcome/ap-production-motion.html"
        kicker="Beat · Record · Change · Produce"
        title="From your voice to a finished song"
        body="Pick a beat, record each part with AP listening, ask for changes like 'make the chorus hit harder', then hear AP's production next to your raw take and keep it."
      />
    </section>
  );
}
