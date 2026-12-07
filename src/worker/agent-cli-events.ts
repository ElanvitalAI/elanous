import type { WorkerEvent } from './contract.js';

/** Optional agent --json --stream-events stdout rows, interleaved with the existing turn results. */
export interface AgentCliEventRow {
  readonly workerEvent: Extract<WorkerEvent, { kind: 'tool' | 'output' }>;
}
