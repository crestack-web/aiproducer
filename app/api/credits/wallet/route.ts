import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getCreditWallet, listCreditLedger } from "@/lib/credits/wallet";
import {
  CREDIT_PACKAGES,
  SONG_PATH_CREDITS,
  SESSION_DOWNLOAD_CREDITS,
  SESSION_DOWNLOAD_USD,
} from "@/lib/credits/catalog";
import { BEAT_CREDIT_COST, getBeatGenQuota } from "@/lib/music-generation/beat-quota-core";

/** GET /api/credits/wallet — balance + recent ledger + catalog */
export async function GET() {
  const { user, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const wallet = await getCreditWallet(user.id);
  const ledger = await listCreditLedger(user.id, 40);
  let beatQuota: {
    isPaid: boolean;
    freeLimit: number;
    freeBaseAllowance: number;
    bonusBeats: number;
    usedSuccessful: number;
    remaining: number;
    freeMaxDurationSec: number;
  } | null = null;
  try {
    const q = await getBeatGenQuota(user.id);
    beatQuota = {
      isPaid: q.isPaid,
      freeLimit: q.freeLimit,
      freeBaseAllowance: q.freeBaseAllowance,
      bonusBeats: Math.max(0, q.freeLimit - q.freeBaseAllowance),
      usedSuccessful: q.usedSuccessful,
      remaining: q.remaining,
      freeMaxDurationSec: q.freeMaxDurationSec,
    };
  } catch (e) {
    console.warn("[credits/wallet] beat quota unavailable", e);
  }
  return NextResponse.json({
    wallet,
    ledger,
    beatQuota,
    catalog: {
      songPathCredits: SONG_PATH_CREDITS,
      sessionDownloadCredits: SESSION_DOWNLOAD_CREDITS,
      sessionDownloadUsd: SESSION_DOWNLOAD_USD,
      beatCreditCost: BEAT_CREDIT_COST,
      packages: CREDIT_PACKAGES,
    },
  });
}
