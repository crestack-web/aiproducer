"use client";

/**
 * Vocals guidance modal — shows how to record each vocal part
 * (lead, doubles, harmonies, ad-libs, background). Fetched from
 * /api/projects/:id/vocals-guidance (Gemini/Lyria model, cached on the
 * project). Opened as a sheet, not a full page.
 */
import { useEffect, useState } from "react";
import {
  VOCAL_GUIDANCE_PARTS,
  type PartGuidance,
  type VocalGuidancePart,
} from "@/lib/vocals-guidance/prompt";
import "@/app/app/suno-ui.css";

const PART_LABEL: Record<VocalGuidancePart, string> = {
  lead: "Lead",
  double: "Doubles",
  harmony: "Harmonies",
  adlib: "Ad-libs",
  background: "Background",
};

type State = {
  parts?: Record<VocalGuidancePart, PartGuidance>;
  source?: string;
  error?: string;
} | null;

export function VocalsGuidanceSheet({
  open,
  projectId,
  onClose,
}: {
  open: boolean;
  projectId: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<State>(null);

  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    setState(null);
    fetch(`/api/projects/${projectId}/vocals-guidance`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Request failed"))))
      .then((j) => {
        if (!cancelled) setState({ parts: j.parts, source: j.source });
      })
      .catch(() => {
        if (!cancelled) setState({ error: "Could not load guidance" });
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  if (!open) return null;
  return (
    <div
      className="ap-sheet-backdrop"
      style={{ zIndex: 2147482900 }}
      role="dialog"
      aria-modal="true"
      aria-label="Vocals guidance"
      onClick={onClose}
    >
      <div className="ap-sheet" onClick={(e) => e.stopPropagation()}>
        <h2 className="ap-sheet-title">Vocals guidance</h2>
        <div className="bx-sheet-scroll" style={{ marginTop: 12 }}>
          {state?.error ? (
            <p style={{ color: "var(--ap-text-muted, #999)", fontSize: 13 }}>{state.error}</p>
          ) : state?.parts ? (
            VOCAL_GUIDANCE_PARTS.map((k) => {
              const g = state.parts![k];
              return (
                <div
                  key={k}
                  style={{
                    padding: "10px 12px",
                    marginBottom: 10,
                    borderRadius: 12,
                    border: "1px solid var(--ap-border, #333)",
                    background: "rgba(255,255,255,0.03)",
                  }}
                >
                  <div style={{ fontWeight: 750, fontSize: 14, marginBottom: 4 }}>{PART_LABEL[k]}</div>
                  <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--ap-text-muted, #999)", lineHeight: 1.45 }}>
                    {g.what}
                  </p>
                  <ol style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: 13, lineHeight: 1.5 }}>
                    {g.steps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ol>
                  <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45 }}>
                    <strong>Example: </strong>
                    {g.example}
                  </p>
                </div>
              );
            })
          ) : (
            <p style={{ color: "var(--ap-text-muted, #999)", fontSize: 13 }}>
              Loading guidance…
            </p>
          )}
        </div>
        <button type="button" className="ap-sheet-btn ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
