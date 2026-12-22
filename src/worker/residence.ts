// RESIDENCE-CONTRACT — where a fleet body lived. S: a subagent can run inside a person's tab, the host's resident process, the batch that
// asked for it, or a child process of its own. Q: how does the fleet compare them, or find the neighbours of a process that died?
// A: every finished body names its home once, and the conductor keeps that name on the goal's outcome row. Observe: outcome.residence.
// Decide: the driver that ran the body answers; a driver that says nothing has the one home its family can have. Recover: a home the
// ledger cannot read stays absent, never guessed.
export const RESIDENCE_KINDS = ['hand-tab', 'resident', 'batch', 'child-harness'] as const;
export type ResidenceKind = typeof RESIDENCE_KINDS[number];
/** `id` names one process: bodies with the same id shared it. */
export interface ResidenceReceipt { readonly kind: ResidenceKind; readonly id: string; readonly build?: string }

const HOME: Readonly<Record<string, ResidenceKind>> = { subagent: 'batch', 'child-harness': 'child-harness', hand: 'hand-tab' };

/** The home of one body · undefined = a driver family with no home on this host (a remote or mission body reports its own). */
export function bodyResidence(driver: string, workerId: string, said?: ResidenceReceipt | null, pid = process.pid): ResidenceReceipt | undefined {
  if (said) return said;
  const kind = HOME[driver];
  // Subagents of one batch share its process; a child harness and a hand tab are a process each.
  return kind && { kind, id: kind === 'batch' ? `batch:${pid}` : workerId };
}

/** A receipt from another host's JSON · undefined = not one. */
export function readResidence(value: unknown): ResidenceReceipt | undefined {
  const v = value as Partial<ResidenceReceipt> | null | undefined;
  if (typeof v !== 'object' || !v || typeof v.id !== 'string' || !v.id || !RESIDENCE_KINDS.includes(v.kind as ResidenceKind)) return undefined;
  return { kind: v.kind!, id: v.id, ...(typeof v.build === 'string' && v.build ? { build: v.build } : {}) };
}
