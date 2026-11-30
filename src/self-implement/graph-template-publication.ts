import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { proposeGraphTemplatePromotion, rollbackGraphTemplatePromotion, type GraphTemplatePromotion } from './graph-template-promotion.js';

/** Local, single-writer publication journal. Evidence is supplied by the caller; this module does not verify its provenance. */
export type PromotionEvidence = { kpi: number; replay: boolean; backtest: boolean; runIds: string[] };
type Intent = { id: string; phase: 'intent'; operation: 'promote' | 'rollback'; path: string; before: string; after: string; promotion: GraphTemplatePromotion; evidence: PromotionEvidence };
type RecordEntry = Intent | { id: string; phase: 'committed' | 'aborted' };

function ledger(root: string): string { return join(root, 'graph-supervisors', 'actions.jsonl'); }
function append(root: string, entry: RecordEntry): void {
  const path = ledger(root);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(entry) + '\n');
}
function entries(root: string): RecordEntry[] {
  try { return readFileSync(ledger(root), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as RecordEntry); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
}
function locked<T>(root: string, fn: () => T): T {
  const dir = join(root, 'graph-supervisors'); mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'publication.lock');
  try { mkdirSync(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // Single-writer recovery: only reclaim a recorded owner on this host that is
    // definitely dead. Missing/foreign/ambiguous ownership stays fail-closed.
    let owner: { host: string; pid: number };
    try { owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')); }
    catch { throw new Error('publication lock has no recoverable owner'); }
    if (owner.host !== hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 0)
      throw new Error('publication lock owner is not local');
    try { process.kill(owner.pid, 0); throw new Error('publication lock owner is alive'); }
    catch (probe) { if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe; }
    rmSync(lock, { recursive: true });
    mkdirSync(lock);
  }
  try {
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ host: hostname(), pid: process.pid }), { flag: 'wx' });
    return fn();
  } finally { rmSync(lock, { recursive: true }); }
}
function reconcile(root: string): void {
  const all = entries(root);
  const finished = new Set(all.filter(e => e.phase !== 'intent').map(e => e.id));
  for (const item of all) if (item.phase === 'intent' && !finished.has(item.id)) {
    const current = readFileSync(item.path, 'utf8');
    if (current === item.after) append(root, { id: item.id, phase: 'committed' });
    else if (current === item.before) append(root, { id: item.id, phase: 'aborted' });
    else throw new Error(`publication recovery conflict: ${item.id}`);
  }
}
function apply(root: string, intent: Intent, injectAfterPublication?: () => void): void {
  append(root, intent);
  const tmp = join(dirname(intent.path), `.graph-promotion-${intent.id}.tmp`);
  writeFileSync(tmp, intent.after, { flag: 'wx' });
  renameSync(tmp, intent.path);
  injectAfterPublication?.();
  append(root, { id: intent.id, phase: 'committed' });
}
export function recoverGraphPublications(root: string): void { locked(root, () => reconcile(root)); }
export function publishGraphTemplate(input: { root: string; path: string; candidateSource: string; reason: string; evidence: PromotionEvidence; effectiveCap: number; injectAfterPublication?: () => void }): GraphTemplatePromotion {
  return locked(input.root, () => {
    reconcile(input.root);
    if (input.effectiveCap !== 3) throw new Error('template publication requires L3');
    const ev = input.evidence;
    if (!ev || !Number.isFinite(ev.kpi) || ev.replay !== true || ev.backtest !== true) throw new Error('KPI, replay and backtest evidence required');
    const before = readFileSync(input.path, 'utf8');
    const result = proposeGraphTemplatePromotion({ currentSource: before, candidateSource: input.candidateSource, reason: input.reason, evidenceRunIds: ev.runIds });
    if (!result.ok) throw new Error(result.errors.join('; '));
    apply(input.root, { id: randomUUID(), phase: 'intent', operation: 'promote', path: input.path, before, after: input.candidateSource, promotion: result.promotion, evidence: ev }, input.injectAfterPublication);
    return result.promotion;
  });
}
export function rollbackPublishedGraphTemplate(input: { root: string; path: string; promotion: GraphTemplatePromotion; evidence: PromotionEvidence; effectiveCap: number; injectAfterPublication?: () => void }): void {
  locked(input.root, () => {
    reconcile(input.root);
    if (input.effectiveCap !== 3) throw new Error('template rollback requires L3');
    const before = readFileSync(input.path, 'utf8');
    const result = rollbackGraphTemplatePromotion(before, input.promotion);
    if (!result.ok) throw new Error(result.errors.join('; '));
    apply(input.root, { id: randomUUID(), phase: 'intent', operation: 'rollback', path: input.path, before, after: result.source, promotion: input.promotion, evidence: input.evidence }, input.injectAfterPublication);
  });
}
