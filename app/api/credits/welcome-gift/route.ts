import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { grantCredits } from "@/lib/credits/wallet";
import { welcomeBeatCredits, welcomeGiftIdempotencyKey } from "@/lib/credits/welcome-gift";

/** Grant the new-user beat gift once per account. Safe to retry. */
export async function POST() {
  const { user, error } = await requireUser();
  if (error || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const amount = welcomeBeatCredits();
  const result = await grantCredits({
    userId: user.id,
    amount,
    idempotencyKey: welcomeGiftIdempotencyKey(user.id),
    entryType: "promo",
    reference: "welcome_beat_gift",
    note: "Welcome gift — one AI beat generation",
    metadata: { offer: "first_beat", credits: amount },
  });

  if (!result.ok) {
    console.error("[welcome-gift]", result.error);
    return NextResponse.json({ error: "Could not add your welcome credits" }, { status: 500 });
  }

  return NextResponse.json({ ok: true, amount, balance: result.balance, alreadyApplied: result.alreadyApplied });
}
