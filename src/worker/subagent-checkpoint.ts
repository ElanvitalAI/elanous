// W95 (#49918) wire format: plan/definition/base/patch/done/conversation/receipt.
// Structured relay metadata occupies conversation; ordinary W95 summaries also resume.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
export interface SubagentCheckpoint {
  schema: 'subagent-checkpoint@1'; cell: string; goal: string; acceptance: string[];
  definition: string; base: string; receipt?: AgentSnapshot['receipt'];
  workspace: string; branch: string; savedAt: number;
  plan: { done: string[]; remaining: string[] };
  decisions: { decision: string; why: string }[];
  files: string[]; snapshot: { patch: string };
  tests: { file: string; status: 'GREEN' | 'RED' | 'UNKNOWN' }[];
  questions: string[]; history: { brain: string; body: string }[];
}
export function checkpoint(value: unknown): SubagentCheckpoint {
  const b = value as SubagentCheckpoint;
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
  if (!b || b.schema !== 'subagent-checkpoint@1'
    || ![b.cell, b.goal, b.workspace, b.branch, b.definition, b.base].every(x => typeof x === 'string' && x.length > 0)
    || !Number.isFinite(b.savedAt) || !strings(b.acceptance) || !b.acceptance.length
    || !strings(b.plan?.done) || !strings(b.plan?.remaining) || !strings(b.files) || !strings(b.questions)
    || !b.snapshot || typeof b.snapshot.patch !== 'string'
    || !Array.isArray(b.decisions) || !b.decisions.every(d => d && typeof d.decision === 'string' && typeof d.why === 'string')
    || !Array.isArray(b.tests) || !b.tests.every(t => t && typeof t.file === 'string' && ['GREEN', 'RED', 'UNKNOWN'].includes(t.status))
    || !Array.isArray(b.history) || !b.history.every(h => h && typeof h.brain === 'string' && typeof h.body === 'string'))
    throw Error('Invalid subagent checkpoint');
  return b;
}
export function writeRelayState(file: string, state: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flush: true });
    renameSync(tmp, file);
    const fd = openSync(dirname(file), 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } finally { rmSync(tmp, { force: true }); }
}
// Keep this wire shape compatible with AgentCheckpoint in W95; no separate relay checkpoint file format.
export interface AgentSnapshot {
  version: 1; plan: string; definition: string; base: string; patch: string;
  done: string[]; conversation: string; attemptAt?: number; result?: string;
  receipt: { checkpointId: string; doneSteps: number; resumeCount: number; lostMinutes: number };
}
export function writeCheckpoint(file: string, baton: SubagentCheckpoint) {
  const b = checkpoint(baton);
  const state: AgentSnapshot = { version: 1, plan: b.goal, definition: b.definition, base: b.base,
    patch: b.snapshot.patch, done: b.plan.done, conversation: JSON.stringify(b), attemptAt: b.savedAt,
    receipt: b.receipt ?? { checkpointId: b.cell, doneSteps: b.plan.done.length, resumeCount: 0, lostMinutes: 0 } };
  writeRelayState(file, state);
}
export function readCheckpoint(file: string, identity: SubagentCheckpoint) {
  const s = JSON.parse(readFileSync(file, 'utf8')) as AgentSnapshot;
  if (!s || s.version !== 1 || s.plan !== identity.goal || s.definition !== identity.definition || s.base !== identity.base
    || s.receipt?.checkpointId !== identity.cell || !Array.isArray(s.done) || !s.done.every(x => typeof x === 'string')
    || s.receipt.doneSteps !== s.done.length || !Number.isSafeInteger(s.receipt.resumeCount) || s.receipt.resumeCount < 0
    || !Number.isFinite(s.receipt.lostMinutes) || s.receipt.lostMinutes < 0 || typeof s.patch !== 'string'
    || typeof s.conversation !== 'string' || s.result !== undefined
    || (s.attemptAt !== undefined && !Number.isFinite(s.attemptAt))) throw Error('Checkpoint identity or schema mismatch');
  let metadata: SubagentCheckpoint;
  try { metadata = checkpoint(JSON.parse(s.conversation)); }
  catch {
    // W95 plain summaries have no test/decision provenance: keep unknowns explicit.
    metadata = { ...identity, decisions: [], tests: identity.tests.map(t => ({ ...t, status: 'UNKNOWN' })),
      questions: [...identity.questions, 'Reconcile remaining steps and tests from the W95 summary.'] };
  }
  if (metadata.cell !== identity.cell || metadata.workspace !== identity.workspace || metadata.branch !== identity.branch)
    throw Error('Checkpoint identity mismatch');
  return checkpoint({ ...metadata, receipt: s.receipt, savedAt: s.attemptAt ?? identity.savedAt, snapshot: { patch: s.patch },
    plan: { done: s.done, remaining: metadata.plan.remaining } });
}
