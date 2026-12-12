/**
 * AP Credits charged once per beat generation above the free allowance.
 *
 * Kept free of server imports so the Studio UI and the server quota share the
 * same default. The server may override it with BEAT_CREDIT_COST.
 */
export const DEFAULT_BEAT_CREDIT_COST = 10;
