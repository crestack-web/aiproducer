"use client";

import React, { useState } from "react";
import Link from "next/link";

const START_HREF = "/auth?mode=signup&next=/onboarding";

/**
 * Hero product walkthrough — AP (Wave-style producer) guides artists through the real
 * AP Studio screens (Create, Record, Shape, Produce). Replaces the screenshot slider.
 * Self-contained motion stage served from /welcome/ap-hero-walkthrough.html.
 */
export function WelcomeProductDemo() {
  const [loaded, setLoaded] = useState(false);
  return (
    <section
      className="product-demo"
      id="workspace"
      aria-label="AP Studio walkthrough"
      style={{ maxWidth: 1180, width: "100%", marginLeft: "auto", marginRight: "auto" }}
    >
      <div className="product-demo-card">
        <h2 className="product-demo-title">AP walks you through it</h2>
        <p className="product-demo-body">
          See the real Studio: describe your beat, record every part as its own track in the Console,
          ask AP for changes, then let AP produce the finished song.
        </p>
        <div className="product-demo-frame" style={{ aspectRatio: "16 / 9", position: "relative" }}>
          <iframe
            src="/welcome/ap-hero-walkthrough.html"
            title="AP Studio walkthrough with AP"
            loading="eager"
            onLoad={() => setLoaded(true)}
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0, display: "block", opacity: loaded ? 1 : 0, transition: "opacity .4s" }}
          />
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
