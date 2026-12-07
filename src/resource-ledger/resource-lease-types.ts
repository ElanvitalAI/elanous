export const RESOURCE_LANES = ['gate', 'train', 'ta', 'hand', 'warm', 'bench', 'unknown'] as const;
export type ResourceLane = typeof RESOURCE_LANES[number];

export interface ResourceLease {
  id: string;
  fp: string;
  host: string;
  lane: ResourceLane;
  resources: { cpu?: number; memoryBytes?: number; shards?: number; pods?: number };
  mission: { cell?: string; goalId?: string; pr?: number };
  ttlMs: number;
  heartbeatAt: string;
  startedAt: string;
  endedAt?: string;
  endReason?: string;
  stoppedBy?: string;
}
