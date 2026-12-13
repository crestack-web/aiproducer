/**
 * Browser-safe env flag read for the mastering chain.
 *
 * The mastering agent is also imported by client code (Console export
 * mastering), where `process` does not exist. Defaults match the server
 * behavior: the flag is enabled unless explicitly set to "0".
 */
export function apEnvFlagEnabled(name: string): boolean {
  if (typeof process === "undefined") return true;
  return process.env?.[name] !== "0";
}
