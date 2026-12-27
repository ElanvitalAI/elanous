import type { WorkerWatchDeps } from '../../loop-agent/v3/worker-watch-kind.js';
import type { AgentBody, TickNodeRunner } from '../../loop-agent/runtime.js';
import type { AlarmKind, TraceRow } from './detectors.js';
import type { ExpectKind, SceneCell, SceneMail } from './scene.js';

export const MIN_MS = 60_000;

export interface ElanSimEvent { readonly tick: number; readonly kind: ExpectKind | 'diagnosis'; readonly row?: string; readonly from?: string; readonly to?: string; readonly alarm?: AlarmKind; readonly detail: string }

export interface World {
  measures: Record<string, number | null>;
  boards: { current: string; next: string | null; ready: Record<string, SceneCell[]> } | null;
  tabs: Record<string, boolean>;
  context: Record<string, string>;
  situation: string;
  brain: string[] | null;
  brainCalls: number;
  /** TC-ELAN-ACTS-ON-MAIL: the Elan's unread mail (scene mail arrives per tick · an ack removes it) */
  inbox: SceneMail[];
}
export interface Recorder { tick: number; events: ElanSimEvent[]; trace: TraceRow[] }

export interface Binder {
  readonly body: AgentBody;
  readonly workerWatch?: WorkerWatchDeps;
  behaviorFacts?(): Readonly<Record<string, number | null>>;
  /** Snapshot before a tick for fact-based behavior expectations. */
  expectationFacts?(): Readonly<Record<string, number | null>>;
  /** the world's KPI value for the card's KPI (a tick the agent did not wake) */
  worldKpi(): number | null;
  /** Optional primary KPI reading from the bound world when a v3 agent declares tier: primary KPIs. */
  primaryKpi?(now: Date): { readonly name: string; readonly value: number | null } | null;
  readonly nodeRunners?: Readonly<Record<string, TickNodeRunner>>;
}

export class UnsupportedError extends Error {}
