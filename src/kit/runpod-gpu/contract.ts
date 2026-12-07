/** A single-use row from the operator's approved budget ledger. */
export interface GpuApproval {
  line: string;
  endpoint: string;
  workerImage: string;
  maxSeconds: number;
  startupSeconds: number;
  maxMicros: number;
  microsPerSecond: number;
}

export interface GpuPolicy {
  mcpUrl: string;
  serverlessUrl: string;
  gpuPool: string;
  gpuType: string;
  model: string;
  secretRef: string;
  idleSeconds: number;
  pollMs: number;
  requestMs: number;
}

export type GpuEvent =
  | { kind: 'guardian-reserved'; line: string; limitMicros: number }
  | { kind: 'external-mcp'; source: 'runpod/runpod-mcp'; vendored: false }
  | { kind: 'submitted'; job: string }
  | { kind: 'guardian-stop'; reason: 'requested' | 'deadline' | 'failure'; job?: string }
  | { kind: 'workers-drained'; workers: 0 }
  | { kind: 'receipt'; job: string; model: string; executionSeconds: number; estimatedMicros: number }
  | { kind: 'failed'; reason: 'budget' | 'secret' | 'endpoint' | 'stopped' | 'provider' | 'unconfirmed' };

export interface GpuDependencies {
  reserve(line: string): boolean;
  readSecret(ref: string): Promise<string | null>;
  record(event: GpuEvent): void;
  signal: AbortSignal;
  fetch?: typeof globalThis.fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}
