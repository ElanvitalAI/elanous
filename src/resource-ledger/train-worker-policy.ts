// Leaf type module (no imports) — the train worker supervisor policy shape, re-exported by resource-ledger.ts.
// user-config/schema.ts imports it from here so the config types do not pull the resource ledger into every program (CHAIN-CUT-4).

/** Human-authored, durable policy for the train worker supervisor. */
export interface TrainWorkerPolicy {
  minWorkers: number;
  maxWorkers: number;
  scaleDownCpuPercent: number;
  scaleUpCpuPercent: number;
  gateReserveWorkers: number;
}
