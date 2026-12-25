import type { VocalGuidancePart } from "./prompt";

// Standard educational performances only; NEVER copy personal project audio here.
export const SHARED_EXAMPLE_PREFIX = "shared/vocals-guidance/v1/";
export function sharedExamplePath(part: VocalGuidancePart): string {
  return `${SHARED_EXAMPLE_PREFIX}${part}.audio`;
}

export async function getSharedExample(part: VocalGuidancePart, io: {
  exists: (path: string) => Promise<boolean>;
  prepare?: () => Promise<void>;
  claim: (path: string) => Promise<boolean>;
  generate: (path: string) => Promise<void>;
}): Promise<{ path: string; cached: boolean } | null> {
  const path = sharedExamplePath(part);
  if (await io.exists(path)) return { path, cached: true };
  await io.prepare?.();
  // Durable conditional object creation arbitrates across users/server instances.
  // Never expire a claim automatically: uncertain provider completion must not
  // silently cause another billed generation. Failed claims need operator review.
  if (!(await io.claim(`${path}.claim`))) {
    return (await io.exists(path)) ? { path, cached: true } : null;
  }
  await io.generate(path);
  return { path, cached: false };
}
