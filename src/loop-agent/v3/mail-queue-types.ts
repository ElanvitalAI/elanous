// Leaf types the queue body names. The land graph counts every type import, so these shapes stay here
// instead of pulling runtime.ts, steward-mail.ts, decision-routing, or loop-threads into this module.
export interface QueueSubject { readonly id: string; readonly kind: string; readonly summary: string; readonly ageMin?: number }
export interface QueueObservation {
  readonly kpi: number | null;
  readonly subjects: readonly QueueSubject[];
  readonly facts: readonly string[];
  readonly patterns?: readonly { readonly key: string; readonly lesson: string }[];
  readonly incidents?: readonly { readonly key: string; readonly owner: string; readonly detail: string; readonly severity?: string; readonly refs?: readonly string[] }[];
  readonly unreadable?: string;
}
export interface QueuePlannedAction { readonly action: string; readonly target: string; readonly why: string }
export interface QueueActionResult {
  readonly ok: boolean; readonly line: string; readonly ref?: string; readonly undo?: string; readonly before?: string; readonly after?: string;
  readonly deferred?: boolean;
  readonly readback?: { readonly action: string; readonly target?: string; readonly ref?: string; readonly deadlineMin?: number; readonly owner?: string; readonly severity?: string };
}
export interface QueueActionDef {
  readonly describe: string;
  run(target: string, ctx: { readonly now: Date; readonly obs: QueueObservation; readonly by: string }): Promise<QueueActionResult> | QueueActionResult;
}
export interface QueueAgentBody {
  observe(ctx: { readonly now: Date }): Promise<QueueObservation> | QueueObservation;
  plan(obs: QueueObservation, ctx: { readonly now: Date }): readonly QueuePlannedAction[];
  readonly actions: Readonly<Record<string, QueueActionDef>>;
}

export type QueueStewardReason =
  | 'crown' | 'hand' | 'p0' | 'decision' | 'hq-reason'
  | 'self' | 'duplicate' | 'ack' | 'ledger-fact'
  | 'status-reply' | 'routine-request' | 'info' | 'no-kind'
  | 'jev-wake' | 'case-notice' | 'auto-answered';

export interface QueueDecisionKind {
  readonly kind: string; readonly tier: string; readonly owner: string; readonly dueMin: number;
}
export interface QueueDecisionRouting {
  readonly kinds: ReadonlyMap<string, QueueDecisionKind>;
}

export interface QueueOpInbound {
  readonly total: number; readonly bypass: number; readonly perDay: number;
  readonly bypassShare: number | null; readonly topBypass: readonly string[];
}

export interface QueueThreadSpec { readonly id: string; readonly lagTargetMin: number }
export interface QueueLoopThreadsDecl {
  readonly threads: readonly QueueThreadSpec[];
  readonly backlogTicks: number;
  readonly incidentOwner: string;
}
export interface QueueThreadStat {
  readonly id: string; readonly usedSec: number | null; readonly budgetSec: number;
  readonly lagMin: number | null; readonly done: number; readonly deferred: number;
}
