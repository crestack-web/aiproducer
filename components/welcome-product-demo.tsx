"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";

const START_HREF = "/auth?mode=signup&next=/onboarding";
/** Fallback if a slide's animation never reports it finished */
const FALLBACK_MS = 24000;

type Slide = {
  id: "create" | "console";
  title: string;
  body: string;
  src: string;
  label: string;
};

/**
 * Hero slideshow — each slide is a close-up motion graphic of the real screen,
 * with AP (Wave-style producer) walking artists through it. Advances when a
 * slide's animation finishes (postMessage "ap-slide-done"), with a timer fallback.
 */
const SLIDES: Slide[] = [
  {
    id: "create",
    title: "Create your beat",
    body:
      "Describe the mood, pick genre, instruments and tempo — AP builds the instrumental. Or upload your own beat. Then head to the Booth or Console.",
    src: "/welcome/ap-hero-walkthrough.html?part=create",
    label: "Close-up walkthrough of Create your beat, guided by AP",
  },
  {
    id: "console",
    title: "Your complete creative workspace",
    body:
      "The Console puts every part on its own track — lead, doubles, harmonies, ad-libs — with your beat on top. Tell AP what to change, then hit Produce.",
    src: "/welcome/ap-hero-walkthrough.html?part=console",
    label: "Close-up walkthrough of the AP Studio Console with multiple tracks, guided by AP",
  },
];

export function WelcomeProductDemo() {
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const slide = SLIDES[index];
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setLoaded(false);
    const next = () => setIndex((i) => (i + 1) % SLIDES.length);
    timer.current = window.setTimeout(next, FALLBACK_MS);
    const onMsg = (e: MessageEvent) => {
      const d = (e.data || {}) as { type?: string; part?: string };
      if (d.type === "ap-slide-done" && d.part === slide.id) {
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(next, 600);
      }
    };
    window.addEventListener("message", onMsg);
    return () => {
      window.removeEventListener("message", onMsg);
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [index, slide.id]);

  return (
    <section
      className="product-demo"
      id="workspace"
      aria-label="AP Studio walkthrough"
      style={{ maxWidth: 1180, width: "100%", marginLeft: "auto", marginRight: "auto" }}
    >
      <div className="product-demo-card">
        <h2 className="product-demo-title">{slide.title}</h2>
        <p className="product-demo-body">{slide.body}</p>
        <div className="product-demo-frame" style={{ aspectRatio: "16 / 9", position: "relative" }}>
          <iframe
            key={slide.id}
            src={slide.src}
            title={slide.label}
            loading="eager"
            onLoad={() => setLoaded(true)}
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0, display: "block", opacity: loaded ? 1 : 0, transition: "opacity .4s" }}
          />
        </div>
        <div className="product-demo-dots" role="tablist" aria-label="Walkthrough slides">
          {SLIDES.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-label={s.title}
              onClick={() => setIndex(i)}
              className={`product-demo-dot${i === index ? " on" : ""}`}
              style={{ border: 0, padding: 0, cursor: "pointer" }}
            />
          ))}
        </div>
        <div className="product-demo-cta">
          <Link href={START_HREF} className="primary">
            Open Studio
          </Link>
        </div>
      </div>
    </section>
  );
}
