/** One welcome gift covers one paid AI beat generation at the current credit price. */
export function welcomeBeatCredits(rawCost = process.env.BEAT_CREDIT_COST): number {
  const parsed = Math.floor(Number(rawCost || 10));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
}

export function welcomeGiftIdempotencyKey(userId: string): string {
  return `welcome-beat:${userId}`;
}
