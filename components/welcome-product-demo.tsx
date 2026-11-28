"use client";

import React, { useState } from "react";
import Link from "next/link";

const START_HREF = "/auth?mode=signup&next=/onboarding";

/**
 * Hero walkthrough — a full motion graphic (no screenshots) rebuilt from the real
 * AP Studio screens: close-ups of Create your beat, the Booth and the Console, with
 * AP (Wave-style producer) guiding. Shown borderless so it reads as part of the page.
 */
export function WelcomeProductDemo() {
  const [loaded, setLoaded] = useState(false);
  return (
    <section
      id="workspace"
      aria-label="How AP Studio works"
      style={{ width: "100%", maxWidth: 1200, margin: "8px auto 40px", padding: "0 12px" }}
    >
      <div style={{ position: "relative", width: "100%", aspectRatio: "16 / 9" }}>
        <iframe
          src="/welcome/ap-hero-walkthrough.html"
          title="How AP Studio works: create a beat, record in the Booth, build tracks in the Console, with AP guiding"
          loading="eager"
          onLoad={() => setLoaded(true)}
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            border: 0,
            background: "transparent",
            display: "block",
            opacity: loaded ? 1 : 0,
            transition: "opacity .5s",
          }}
        />
      </div>
      <div style={{ textAlign: "center", marginTop: 16 }}>
        <Link href={START_HREF} className="primary">
          Open Studio
        </Link>
      </div>
    </section>
  );
}
