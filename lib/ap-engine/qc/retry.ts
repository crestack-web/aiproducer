import type { ProductionDecision, QcResult } from "../types";
import { adjustDecisionForRetry } from "../production/decision-engine";

/**
 * Retry when the render is fatally broken, or when QC found a fixable problem
 * (vocal buried/too loud vs the beat, loudness too hot/quiet, true peak over, clipping).
 * Driven by explicit adjust codes, so every retry changes at least one setting.
 */
export function shouldRetry(qc: QcResult, retryCount: number, maxRetries = 1): boolean {
  if (retryCount >= maxRetries) return false;
  if (!qc.passed) return true;
  return (qc.adjust?.length ?? 0) > 0;
}

/** Codes the retry acts on: fatal issues plus the non-fatal adjust codes. */
export function retryCodes(qc: QcResult): string[] {
  return Array.from(new Set([...(qc.issues || []), ...(qc.adjust || [])]));
}

export function decisionAfterQc(decision: ProductionDecision, qc: QcResult): ProductionDecision {
  return adjustDecisionForRetry(decision, retryCodes(qc));
}
