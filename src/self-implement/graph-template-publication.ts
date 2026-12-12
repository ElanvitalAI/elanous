import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { graphRunCap, parseCapLevel, type CapLevel } from '../graph-runner/cap-inherit.js';
import { loadGraphPublishPolicy } from '../graph-runner/graph-publish.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { readSpacePolicyLock, spaceLockIssuesForSource } from '../graph-v2/space-scope-lock.js';
import { parse as parseYaml } from 'yaml';
import { parseGraphTemplateSource, proposeGraphTemplatePromotion, rollbackGraphTemplatePromotion, type GraphTemplatePromotion } from './graph-template-promotion.js';
import type { GraphTemplateSpec } from './graph-yaml.js';

/**
 * Local, single-writer publication journal (simulation boundary: 내부 문서 `GRAPH-CAP-PROMOTION-SIM-BOUNDARY`).
 * Nothing the caller asserts is trusted: the structural cap comes from the template's own declaration (min with the
 * parent's, which can only lower it), the authority from a `scope: template` primary supervisor declared there, and the
 * KPI/replay/backtest score from evidence records written once by `recordGraphPromotionEvidence` and bound to the
 * candidate's graph hash.
 */
export interface GraphPromotionEvidenceInput {
  readonly runId: string;
  readonly graphId: string;
  /** graphVersionHash of the candidate the run scored — evidence for one candidate never promotes another. */
  readonly candidateGraphHash: string;
  readonly kpi: number;
  readonly baselineKpi: number;
  readonly replay: { readonly passed: boolean; readonly runs: number };
  readonly backtest: { readonly passed: boolean; readonly samples: number };
  /** Who produced the score (a seat or graph id) — recorded, not used as authority. */
  readonly producer: string;
}
export interface GraphPromotionEvidence extends GraphPromotionEvidenceInput { readonly producedAt: string }
/** The acceptance policy is explicit per publication (YAML-first: no hardcoded freshness window here). */
export interface GraphPromotionPolicy {
  /** Oldest evidence accepted, in ms — required, positive. */
  readonly maxAgeMs: number;
  /** KPI must beat the baseline by at least this much (default: strictly greater). */
  readonly minKpiGain?: number;
}
/** What the journal keeps for each evidence record a publication relied on. */
export type PromotionEvidence = { runIds: string[]; records: { runId: string; sha256: string; kpi: number; baselineKpi: number; producedAt: string }[] };
type Intent = { id: string; phase: 'intent'; operation: 'promote' | 'rollback'; path: string; before: string; after: string; promotion: GraphTemplatePromotion; evidence: PromotionEvidence; supervisorRef: string; effectiveCap: CapLevel };
type RecordEntry = Intent | { id: string; phase: 'committed' | 'aborted' };

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function evidencePath(root: string, runId: string): string {
  if (!RUN_ID.test(runId)) throw new Error(`invalid evidence run id: ${JSON.stringify(runId)}`);
  return join(root, 'graph-supervisors', 'evidence', `${runId}.json`);
}

/** The score producer's door: one immutable record per run (a second write for the same run id is refused). */
export function recordGraphPromotionEvidence(root: string, input: GraphPromotionEvidenceInput, now: Date = new Date()): GraphPromotionEvidence {
  const path = evidencePath(root, input.runId);
  if (typeof input.graphId !== 'string' || !input.graphId || typeof input.candidateGraphHash !== 'string' || !/^[0-9a-f]{16,}$/.test(input.candidateGraphHash))
    throw new Error('evidence must name its graph and candidate graph hash');
  if (!Number.isFinite(input.kpi) || !Number.isFinite(input.baselineKpi)) throw new Error('evidence KPI and baseline must be finite');
  if (typeof input.replay?.passed !== 'boolean' || !Number.isSafeInteger(input.replay.runs) || input.replay.runs < 1 ||
      typeof input.backtest?.passed !== 'boolean' || !Number.isSafeInteger(input.backtest.samples) || input.backtest.samples < 1)
    throw new Error('evidence needs replay runs and backtest samples');
  if (typeof input.producer !== 'string' || !input.producer.trim()) throw new Error('evidence needs a producer');
  const record: GraphPromotionEvidence = { ...input, producedAt: now.toISOString() };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record), { flag: 'wx' });
  return record;
}

/** Load and check every evidence record against the promotion it is offered for. */
function acceptedEvidence(root: string, promotion: GraphTemplatePromotion, policy: GraphPromotionPolicy, now: Date): PromotionEvidence {
  const maxAge = policy?.maxAgeMs;
  if (typeof maxAge !== 'number' || !Number.isFinite(maxAge) || maxAge <= 0) throw new Error('an explicit evidence freshness policy (maxAgeMs) is required');
  const minGain = policy.minKpiGain ?? 0;
  const records: PromotionEvidence['records'] = [];
  for (const runId of promotion.evidenceRunIds) {
    let text: string;
    try { text = readFileSync(evidencePath(root, runId), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`no recorded evidence for run ${runId}`);
      throw error;
    }
    const ev = JSON.parse(text) as GraphPromotionEvidence;
    if (ev.runId !== runId || ev.graphId !== promotion.graphId) throw new Error(`evidence ${runId} is for another graph or run`);
    if (ev.candidateGraphHash !== promotion.promotedGraphHash) throw new Error(`evidence ${runId} scored a different candidate`);
    const at = Date.parse(ev.producedAt);
    if (!Number.isFinite(at) || at > now.getTime() || now.getTime() - at > maxAge) throw new Error(`evidence ${runId} is stale or undated`);
    if (!Number.isFinite(ev.kpi) || !Number.isFinite(ev.baselineKpi) || (minGain > 0 ? ev.kpi - ev.baselineKpi < minGain : ev.kpi <= ev.baselineKpi))
      throw new Error(`evidence ${runId} KPI does not beat its baseline`);
    if (ev.replay?.passed !== true || ev.backtest?.passed !== true) throw new Error(`evidence ${runId} replay or backtest did not pass`);
    records.push({ runId, sha256: createHash('sha256').update(text).digest('hex'), kpi: ev.kpi, baselineKpi: ev.baselineKpi, producedAt: ev.producedAt });
  }
  return { runIds: [...promotion.evidenceRunIds], records };
}

/**
 * The cap a template publication runs under: the current template's declared structural cap, lowered by the parent's
 * remaining cap. A template with no v2 cap declaration (or a v1 template) gets its layer default, never L3 — the caller
 * cannot raise it. The supervisor must be the template's `primary` with `scope: template` (an ARG run-scope supervisor
 * holds no template authority).
 */
function templateAuthority(current: GraphTemplateSpec, supervisorRef: string, inheritedCap: CapLevel | undefined): CapLevel {
  const supervisor = current.supervisors?.find(item => item.ref === supervisorRef);
  if (!supervisor || supervisor.role !== 'primary' || supervisor.scope !== 'template')
    throw new Error(`template publication requires the template's primary scope:template supervisor (${supervisorRef} is not)`);
  const cap = current.v2 ? graphRunCap(current, inheritedCap)?.effective : undefined;
  return cap ?? 0;
}

function capOfSource(source: string, label: string): GraphTemplateSpec {
  const parsed = parseGraphTemplateSource(source);
  if (!parsed.template) throw new Error(`${label}: ${parsed.errors.join('; ')}`);
  return parsed.template;
}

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
/**
 * A journal (graph-supervisors/actions.jsonl) write failed around a publication or rollback. The ledger is a
 * write-ahead log, so the outcome is explicit rather than silent:
 * - `published: false` — the intent row could not be written; the template file was not touched.
 * - `published: true` — the template file now holds the new version but its `committed` row is missing; the intent
 *   row is there, and the next publication/rollback or `recoverGraphPublications` (e.g. after a restart) appends it.
 */
export class GraphPublicationJournalError extends Error {
  readonly operation: Intent['operation'];
  readonly intentId: string;
  readonly published: boolean;
  constructor(intent: Intent, published: boolean, cause: unknown) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(published
      ? `${intent.operation} published but its journal commit row was not written (recovery appends it): ${why}`
      : `${intent.operation} not published: journal intent row could not be written: ${why}`, { cause });
    this.name = 'GraphPublicationJournalError';
    this.operation = intent.operation; this.intentId = intent.id; this.published = published;
  }
}
function apply(root: string, intent: Intent, injectAfterPublication?: () => void): void {
  try { append(root, intent); } catch (cause) { throw new GraphPublicationJournalError(intent, false, cause); }
  const tmp = join(dirname(intent.path), `.graph-promotion-${intent.id}.tmp`);
  writeFileSync(tmp, intent.after, { flag: 'wx' });
  renameSync(tmp, intent.path);
  try {
    injectAfterPublication?.();
    append(root, { id: intent.id, phase: 'committed' });
  } catch (cause) { throw new GraphPublicationJournalError(intent, true, cause); }
}
export function recoverGraphPublications(root: string): void { locked(root, () => reconcile(root)); }

export interface PublishGraphTemplateInput {
  readonly root: string;
  readonly path: string;
  readonly candidateSource: string;
  readonly reason: string;
  /** Run ids whose recorded evidence scores this candidate (see recordGraphPromotionEvidence). */
  readonly evidenceRunIds: readonly string[];
  /** The declared `scope: template` primary supervisor acting. */
  readonly supervisorRef: string;
  /** The parent's remaining cap — can only lower the template's own. */
  readonly inheritedCap?: CapLevel;
  readonly policy: GraphPromotionPolicy;
  readonly now?: Date;
  readonly injectAfterPublication?: () => void;
}

function checkSpaceTemplatePolicy(root: string, source: string): void {
  const lock = readSpacePolicyLock(join(root, loadGraphPublishPolicy().ledgerSubdir, 'space-policy-lock.json'));
  if (!lock) return;
  const doc: unknown = parseYaml(source);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || (doc as Record<string, unknown>).apiVersion !== 'elanous.dev/graph/v2') {
    throw new Error('space policy locks require a v2 graph');
  }
  const issues = [...lowerGraphV2(source, { label: 'template' }).errors, ...spaceLockIssuesForSource(source, 'template', lock)];
  if (issues.length) throw new Error(issues.map(issue => `${issue.path}: ${issue.message}`).join('; '));
}

export function publishGraphTemplate(input: PublishGraphTemplateInput): GraphTemplatePromotion {
  return locked(input.root, () => {
    reconcile(input.root);
    const before = readFileSync(input.path, 'utf8');
    const effectiveCap = templateAuthority(capOfSource(before, 'current'), input.supervisorRef, input.inheritedCap);
    if (effectiveCap !== 3) throw new Error(`template publication requires L3 (effective L${effectiveCap})`);
    checkSpaceTemplatePolicy(input.root, input.candidateSource);
    const result = proposeGraphTemplatePromotion({ currentSource: before, candidateSource: input.candidateSource, reason: input.reason, evidenceRunIds: [...input.evidenceRunIds] });
    if (!result.ok) throw new Error(result.errors.join('; '));
    // The candidate may not raise its own cap or hand template authority to someone else.
    const candidate = capOfSource(input.candidateSource, 'candidate');
    const candidateCap = candidate.v2?.cap === undefined ? undefined : parseCapLevel(candidate.v2.cap);
    if (candidateCap === undefined || candidateCap > effectiveCap) throw new Error('candidate must declare a cap no higher than the effective cap');
    templateAuthority(candidate, input.supervisorRef, input.inheritedCap);
    const evidence = acceptedEvidence(input.root, result.promotion, input.policy, input.now ?? new Date());
    apply(input.root, { id: randomUUID(), phase: 'intent', operation: 'promote', path: input.path, before, after: input.candidateSource,
      promotion: result.promotion, evidence, supervisorRef: input.supervisorRef, effectiveCap }, input.injectAfterPublication);
    return result.promotion;
  });
}

export function rollbackPublishedGraphTemplate(input: { root: string; path: string; promotion: GraphTemplatePromotion; supervisorRef: string; inheritedCap?: CapLevel; injectAfterPublication?: () => void }): void {
  locked(input.root, () => {
    reconcile(input.root);
    const before = readFileSync(input.path, 'utf8');
    const effectiveCap = templateAuthority(capOfSource(before, 'current'), input.supervisorRef, input.inheritedCap);
    if (effectiveCap !== 3) throw new Error(`template rollback requires L3 (effective L${effectiveCap})`);
    const result = rollbackGraphTemplatePromotion(before, input.promotion);
    if (!result.ok) throw new Error(result.errors.join('; '));
    checkSpaceTemplatePolicy(input.root, result.source);
    // The journal ties the rollback to the evidence the promotion was published on (no new score is needed to undo).
    const published = entries(input.root).find((e): e is Intent => e.phase === 'intent' && e.operation === 'promote' && e.promotion.promotedSourceHash === input.promotion.promotedSourceHash);
    if (!published) throw new Error('no journaled publication for this promotion');
    apply(input.root, { id: randomUUID(), phase: 'intent', operation: 'rollback', path: input.path, before, after: result.source,
      promotion: input.promotion, evidence: published.evidence, supervisorRef: input.supervisorRef, effectiveCap }, input.injectAfterPublication);
  });
}
