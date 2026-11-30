import { getActiveBeatInfo } from "@/lib/beats/active-beat";
import { planChargeUsd } from "@/lib/whop";

export type SessionCharge = {
  /** One-song Session price ($4.99) */
  baseUsd: number;
  /** AP-generated beat cost added on top (0 when the free beat covers it or the beat is the user's upload) */
  beatCostUsd: number;
  /** What the buyer is actually charged */
  totalUsd: number;
};

/**
 * Single source of truth for the one-song Session charge. After the free AP beat is used,
 * the AP-generated beat's cost is added to the Session price. Never added for the user's own
 * uploaded beat (meta.beat_generation_billable can be left over from an earlier generated beat).
 */
export async function computeSessionCharge(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  service: any,
  projectId: string,
  meta: Record<string, unknown>
): Promise<SessionCharge> {
  const baseUsd = planChargeUsd("session", "month");
  let beatCostUsd = 0;
  const beatCost = Number(meta.beat_cost_usd) || 0;
  if (meta.beat_generation_billable === true && beatCost > 0) {
    const activeBeat = await getActiveBeatInfo(service, projectId, meta);
    if (!activeBeat.isUserUpload) beatCostUsd = Math.round(beatCost * 100) / 100;
  }
  return { baseUsd, beatCostUsd, totalUsd: Math.round((baseUsd + beatCostUsd) * 100) / 100 };
}
