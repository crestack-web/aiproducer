"use client";

import { IconBack, IconCheck, IconMore } from "./booth-icons";
import { useState } from "react";
import {
  availableLayerOptions,
  canMakeSong,
  fmtSeconds,
  groupBoothParts,
  nextPart,
  progressRatio,
  remainingRequired,
  type BoothLayerKind,
  type BoothPart,
} from "./booth-parts";

const LAYER_LABEL: Record<BoothLayerKind, string> = {
  lead: "Lead",
  double: "Double",
  harmony: "Harmony",
  adlib: "Ad-libs",
  background: "Backing",
};

/** Step 2 — vertical list of song parts the AI wrote. Tap a card to record it. */
export function BoothPlanStep({
  title,
  parts,
  busy,
  error,
  onRetry,
  onBack,
  onMore,
  onRecordPart,
  onRecordNext,
  onMake,
  onAddLayer,
  addingLayer,
  onRelabelPart,
}: {
  title: string;
  parts: BoothPart[];
  busy: boolean;
  error: string | null;
  onRetry?: () => void;
  onBack: () => void;
  onMore: () => void;
  onRecordPart: (id: string) => void;
  onRecordNext: () => void;
  onMake: () => void;
  /** When provided, recorded lead parts offer "+ Add layer" (double, harmony, ad-libs). */
  onAddLayer?: (leadId: string, taskType: string, hint: string) => void;
  /** Lead id currently creating a layer (disables its chips). */
  addingLayer?: string | null;
  /** When provided, recorded parts offer "What is this take?" (relabel what the take really is). */
  onRelabelPart?: (id: string) => void;
}) {
  const [openLayersFor, setOpenLayersFor] = useState<string | null>(null);
  const groups = groupBoothParts(parts);
  const next = nextPart(parts);
  const ready = canMakeSong(parts);
  const left = remainingRequired(parts);
  const pct = Math.round(progressRatio(parts) * 100);

  return (
    <div className="bx">
      <div className="bx-top">
        <button type="button" className="bx-icon-btn" aria-label="Back to beat" onClick={onBack}>
          <IconBack />
        </button>
        <span className="bx-chip">{pct}% recorded</span>
        <button type="button" className="bx-icon-btn" aria-label="More options" onClick={onMore}>
          <IconMore />
        </button>
      </div>

      <p className="bx-eyebrow">Your song plan</p>
      <h1 className="bx-h1">{title}</h1>
      <p className="bx-sub">
        {parts.length === 0
          ? "No parts yet."
          : ready
            ? "Every part is done. Make your song whenever you're ready."
            : `${left} part${left === 1 ? "" : "s"} to go. Tap any card to record it.`}
      </p>
      <div className="bx-progress" aria-hidden>
        <span style={{ width: `${pct}%` }} />
      </div>

      {error ? (
        <p className="bx-error">
          <span>{error}</span>
          {onRetry ? (
            <button type="button" className="bx-chip" style={{ border: 0, cursor: "pointer" }} onClick={onRetry}>
              Retry
            </button>
          ) : null}
        </p>
      ) : null}

      <ul className="bx-parts">
        {groups.map((g, i) => {
          const options = onAddLayer && (g.kind ?? "lead") === "lead" && g.state === "done" ? availableLayerOptions(g) : [];
          const open = openLayersFor === g.id;
          return (
            <li key={g.id} style={{ animationDelay: `${Math.min(i, 10) * 35}ms` }}>
              <button
                type="button"
                className="bx-part"
                data-state={g.state}
                data-next={next?.id === g.id}
                onClick={() => onRecordPart(g.id)}
                aria-label={`${g.label}, ${g.title}${g.state === "done" ? ", recorded" : ""}`}
              >
                <span className="bx-part-num">{g.state === "done" ? <IconCheck /> : i + 1}</span>
                <span className="bx-part-body">
                  <span className="bx-part-title">
                    {g.label}
                    {(g.kind ?? "lead") !== "lead" ? <span className="bx-part-tag">{LAYER_LABEL[g.kind ?? "lead"]}</span> : null}
                    {g.optional ? <span className="bx-part-tag">optional</span> : null}
                  </span>
                  {g.hint ? <span className="bx-part-hint" style={{ display: "block" }}>“{g.hint}”</span> : null}
                </span>
                <span className="bx-part-len">{fmtSeconds(g.durationSec)}</span>
              </button>

              {onRelabelPart && g.state === "done" ? (
                <button
                  type="button"
                  className="bx-addlayer-toggle"
                  style={{ display: "block" }}
                  disabled={busy}
                  aria-label={`What is this take? ${g.label}`}
                  onClick={() => onRelabelPart(g.id)}
                >
                  What is this take?
                </button>
              ) : null}

              {g.layers.length > 0 ? (
                <ul className="bx-layers" aria-label={`Layers for ${g.label}`}>
                  {g.layers.map((l) => (
                    <li key={l.id}>
                      <button
                        type="button"
                        className="bx-layer"
                        data-state={l.state}
                        data-next={next?.id === l.id}
                        onClick={() => onRecordPart(l.id)}
                        aria-label={`${LAYER_LABEL[l.kind ?? "lead"]} for ${g.label}${l.state === "done" ? ", recorded" : ""}`}
                      >
                        <span className="bx-layer-dot">{l.state === "done" ? <IconCheck /> : null}</span>
                        <span className="bx-layer-name">{LAYER_LABEL[l.kind ?? "lead"]}</span>
                        <span className="bx-layer-state">
                          {l.state === "done" ? "Recorded" : l.state === "skipped" ? "Skipped" : "Tap to record"}
                        </span>
                      </button>
                      {onRelabelPart && l.state === "done" ? (
                        <button
                          type="button"
                          className="bx-addlayer-toggle"
                          style={{ display: "block", margin: "2px 0 4px 36px", fontSize: 12 }}
                          disabled={busy}
                          aria-label={`What is this take? ${LAYER_LABEL[l.kind ?? "lead"]} for ${g.label}`}
                          onClick={() => onRelabelPart(l.id)}
                        >
                          What is this take?
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}

              {options.length > 0 ? (
                open ? (
                  <div className="bx-addlayer" role="group" aria-label={`Add a layer to ${g.label}`}>
                    {options.map((o) => (
                      <button
                        key={o.kind}
                        type="button"
                        className="bx-chip bx-addlayer-chip"
                        disabled={busy || addingLayer === g.id}
                        title={o.hint}
                        onClick={() => {
                          setOpenLayersFor(null);
                          onAddLayer?.(g.id, o.taskType, o.hint);
                        }}
                      >
                        + {o.label}
                      </button>
                    ))}
                    <button type="button" className="bx-addlayer-cancel" onClick={() => setOpenLayersFor(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="bx-addlayer-toggle"
                    disabled={busy || addingLayer === g.id}
                    onClick={() => setOpenLayersFor(g.id)}
                  >
                    {addingLayer === g.id ? "Adding…" : "+ Add a double, harmony or ad-libs"}
                  </button>
                )
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="bx-dock">
        <div className="bx-dock-inner">
          {ready ? (
            <button type="button" className="bx-cta glow" disabled={busy} onClick={onMake}>
              Make my song
            </button>
          ) : (
            <button type="button" className="bx-cta" disabled={busy || !next} onClick={onRecordNext}>
              {next ? `Record ${next.label}` : "Record"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
