/** Transport-neutral seam for CAPSULE-ISOLATION-LADDER and pull-worker adapters.
 * Capabilities are positive evidence; an absent declaration never grants isolation.
 * This checks placement compatibility, not filesystem or tool sandbox enforcement.
 */
export type CapsuleLevel = 'L0' | 'L1' | 'L2a' | 'L2b' | 'L3';
export interface CapsuleRequirement {
  readonly level: CapsuleLevel;
  /** Fully resolved execution-host paths, including generated workspace suffixes. */
  readonly paths: readonly string[];
}
export interface CapsuleCapability {
  readonly levels: readonly CapsuleLevel[];
  readonly maxPathChars: number;
}

export function capsulePlacementRefusal(required?: CapsuleRequirement, available?: CapsuleCapability): string | undefined {
  if (!required && !available) return undefined; // Legacy bodies keep their existing contract.
  if (!required) return 'capsule isolation requirement missing';
  if (!available) return 'capsule capability missing';
  if (!available.levels.includes(required.level)) return `capsule isolation ${required.level} unavailable`;
  if (!Number.isSafeInteger(available.maxPathChars) || available.maxPathChars < 1) return 'capsule path limit unavailable';
  if (required.paths.some(path => typeof path !== 'string' || path.length === 0 || path.length > available.maxPathChars)) {
    return 'capsule path refused: empty or over limit';
  }
  return undefined;
}
