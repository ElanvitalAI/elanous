/** Format the RFC-hybrid-sim-real §5 mix vector so simulated boundaries are visible. */
export function formatSimForwardMixVector(entries: ReadonlyArray<{ readonly boundary: string; readonly mode: string }>): string {
  return `mix: ${entries.map((entry) => `${entry.boundary}=${entry.mode}`).join(' · ')}`;
}
