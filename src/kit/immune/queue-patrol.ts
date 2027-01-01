import { debug } from '../../debug/log.js';
import { patrolStuckQueue } from './queue-stuck.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { signatureKey, type AntigenSignature, type Evidence, type MemoryRow, type Treatment } from './types.js';
import { loadMemoryPolicy, readMemory, recall, type MemoryPolicy } from './memory-ledger.js';
import { moveCase, openCase, readCases } from '../case-ledger/index.js';
import { fileQueueStore, landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';
import { checkTreatment, type TregContext, type TregOwnerSignal } from './treg.js';
import { replayVerifier } from './vaccine.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';

export function judgeQueueObservation(input: {
  observation: { signature: AntigenSignature; evidence: Evidence };
  memory: readonly MemoryRow[];
  memoryPolicy: MemoryPolicy;
  verifyReplay: (sha: string) => boolean;
  current: { queued: ReadonlySet<number>; inFlight: ReadonlySet<number> | null; completionRows: readonly string[] | null };
  now: number;
  treg: TregContext;
}): { kind: 'approved'; treatment: Treatment; evidence: Evidence } | { kind: 'refused'; reason: string; signal?: TregOwnerSignal; memorySignal?: boolean } {
  const { signature, evidence } = input.observation;
  const target = Number(signature.target);
  const source = observeRequeuedCar({ line: evidence.line, door: evidence.door, queued: new Set(), inFlight: new Set() }, target);
  if (!source || signature.target !== String(target) || source.signature.zone !== signature.zone || source.signature.antigen !== signature.antigen
      || source.signature.cause !== signature.cause || source.evidence.observedAt !== evidence.observedAt) {
    return { kind: 'refused', reason: 'evidence-mismatch' };
  }
  if (!observeRequeuedCar({ line: evidence.line, door: evidence.door, ...input.current }, target)) return { kind: 'refused', reason: 'stale-observation' };
  if (!Array.isArray(input.current.completionRows)) return { kind: 'refused', reason: 'completion-unavailable' };
  for (const line of input.current.completionRows) {
    let row: unknown;
    try { row = JSON.parse(line); } catch { return { kind: 'refused', reason: 'completion-unavailable' }; }
    if (!row || typeof row !== 'object' || Array.isArray(row)) return { kind: 'refused', reason: 'completion-unavailable' };
    const event = row as Record<string, unknown>;
    if (event.event === 'train.serve-done' && (!Array.isArray(event.cars) || !event.cars.every(n => Number.isSafeInteger(n) && n > 0))) {
      return { kind: 'refused', reason: 'completion-unavailable' };
    }
    if (event.event === 'landed' && (!Number.isSafeInteger(event.pr) || (event.pr as number) <= 0)) return { kind: 'refused', reason: 'completion-unavailable' };
    const landed = event.event === 'landed' && event.pr === target;
    const trainCompletion = event.event === 'train.serve-done' && Array.isArray(event.cars) && event.cars.includes(target);
    if (!landed && !trainCompletion) continue;
    if (typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at))) return { kind: 'refused', reason: 'completion-unavailable' };
    if (trainCompletion && (!Array.isArray(event.landed) || !event.landed.every(n => Number.isSafeInteger(n) && n > 0))) return { kind: 'refused', reason: 'completion-unavailable' };
    if (landed && Date.parse(event.at) >= Date.parse(evidence.observedAt)) return { kind: 'refused', reason: 'subsequently-landed' };
    if (trainCompletion && Date.parse(event.at) > Date.parse(evidence.observedAt)) {
      return { kind: 'refused', reason: (event.landed as number[]).includes(target) ? 'subsequently-landed' : 'superseded-completion' };
    }
    if (trainCompletion && Date.parse(event.at) === Date.parse(evidence.observedAt) && line !== evidence.line) return { kind: 'refused', reason: 'superseded-completion' };
  }
  if (!input.current.completionRows.includes(evidence.line)) return { kind: 'refused', reason: 'source-unavailable' };
  const memory = recall(signature, input.memory, input.memoryPolicy, input.now);
  if (memory.kind !== 'hit') return { kind: 'refused', reason: `memory-${memory.kind}` };
  const prior = memory.row.body.falsePositives === 1 && input.memoryPolicy.false_positive_demote > 1
    ? recall(signature, input.memory.filter(row => {
      const treatment = row.body.treatment as Partial<Treatment> | undefined;
      return row.key !== memory.row.key || row.body.result !== 'false-positive'
        || (treatment !== undefined && (treatment.action !== memory.row.body.treatment.action || treatment.undo !== memory.row.body.treatment.undo));
    }), input.memoryPolicy, input.now)
    : undefined;
  if (memory.row.body.grade !== 'auto' && !(prior?.kind === 'hit' && prior.row.body.grade === 'auto'
      && prior.row.body.treatment.action === memory.row.body.treatment.action
      && prior.row.body.treatment.undo === memory.row.body.treatment.undo)) {
    return { kind: 'refused', reason: 'memory-not-auto', ...(memory.row.body.grade === 'signal-only' && { memorySignal: true }) };
  }
  if (!memory.row.body.simReplaySha || input.verifyReplay(memory.row.body.simReplaySha) !== true) return { kind: 'refused', reason: 'replay-unverified' };
  if (signature.zone !== 'queue' || memory.row.body.treatment.action !== 'requeue') return { kind: 'refused', reason: 'wrong-treatment' };
  const treatment: Treatment = { ...memory.row.body.treatment, target: signature.target, grade: 'auto' };
  const verdict = checkTreatment(treatment, input.treg);
  return verdict.allow ? { kind: 'approved', treatment, evidence } : { kind: 'refused', reason: verdict.reason, ...(verdict.signal && { signal: verdict.signal }) };
}

export interface QueuePatrolObservation {
  /** One unmodified row from the train ledger. */
  line: string;
  door: string;
  queued: ReadonlySet<number>;
  /** Null means the live in-flight state could not be established. */
  inFlight: ReadonlySet<number> | null;
}

export function observeRequeuedCar(input: QueuePatrolObservation, pr: number): { signature: AntigenSignature; evidence: Evidence } | null {
  if (!Number.isSafeInteger(pr) || pr <= 0 || !input.door || input.inFlight === null || input.inFlight.has(pr) || input.queued.has(pr)) return null;
  let row: unknown;
  try { row = JSON.parse(input.line); } catch { return null; }
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const event = row as Record<string, unknown>;
  if (event.event !== 'train.serve-done' || typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at))) return null;
  const lists = [event.cars, event.requeued, event.landed, event.culprits, event.refused];
  if (!lists.every(list => Array.isArray(list) && list.every(n => Number.isSafeInteger(n) && n > 0))) return null;
  const [cars, requeued, landed, culprits, refused] = lists as number[][];
  if (!cars!.includes(pr) || !requeued!.includes(pr) || landed!.includes(pr) || culprits!.includes(pr) || refused!.includes(pr)) return null;
  return {
    signature: { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: String(pr) },
    evidence: { observedAt: event.at, door: input.door, line: input.line },
  };
}

// ── ELAN-IMMUNE-T0-WIRE: the live door. The guardian patrol sub (agent.yaml `subs[patrol].actions: [requeue]`) runs this once
// per pulse: observe the train ledger tail ⊕ the lane queue → recall T-memory → Treg → requeue under the queue lock → read back
// the line → one `immune-queue` case carrying the original evidence and the verified requeue receipt (the next pulse folds it
// into T-memory via readQueueTreatmentEvents). A source row already treated is only re-judged: a later landing records one
// refusal, it is never treated twice.

export interface QueueImmunePorts {
  stateRoot: string;
  now: Date;
  by: string;
  /** default <stateRoot>/land-graph/train/hq-lane.queue (LAND_TRAIN_QUEUE) · lock = `${queue}.lk` (the serve lock) */
  queueFile?: string;
  trainLedger?: string;
  policyDir?: string;
  /** Running package root, including installed policy assets. */
  codeRoot?: string;
  alert?: (key: string, owner: string, body: string) => number | null | void;
  supervisor?: string;
  verifyReplay?: (sha: string) => boolean;
  /** The queue's locked door (default: the file's own). */
  queueStore?: (file: string) => Pick<ReturnType<typeof fileQueueStore>, 'transact'>;
}

export interface QueueImmuneResult { recovered: number[]; refused: Array<{ pr: number; reason: string }>; skipped: string | null }

const CASE_DOMAIN = 'immune-queue';

// The incident and its delivery are different facts. The stable post key lets the mail door deduplicate a retry
// if a process dies after posting but before its receipt is recorded.
function deliverPendingAlerts(p: QueueImmunePorts, attempted: Set<string>): void {
  if (!p.alert) return;
  const unlock = tryAdvisoryFileLock(join(p.stateRoot, 'immune', 'queue-alerts.lock'));
  if (!unlock) return;
  try {
    const cases = readCases(p.stateRoot, CASE_DOMAIN);
    const delivered = new Set(cases.filter(c => c.meta.kind === 'alert-delivered').map(c => c.meta.alertKey));
    for (const c of cases) {
      let owner: string | undefined, body: string | undefined;
      const signal = c.meta.signal as { owner?: unknown; reason?: unknown } | undefined;
      const match = /^queue:(\d+):.*:failure$/u.exec(c.id);
      if (c.meta.kind === 'failure-signature' && c.state !== 'resolved' && c.meta.alertSuppressed !== true && match && p.supervisor) {
        owner = p.supervisor;
        body = `Guardian could not verify requeue for PR #${match[1]}. Inspect the immune-queue receipt.`;
      } else if (c.meta.memorySignal === true) {
        const pr = (c.meta.signature as { target?: unknown } | undefined)?.target;
        if (typeof pr === 'string') { owner = c.owner; body = `Immune memory is signal-only for PR #${pr}; automatic requeue was not attempted.`; }
      } else if (signal && typeof signal.owner === 'string' && typeof signal.reason === 'string') {
        const pr = (c.meta.signature as { target?: unknown } | undefined)?.target;
        if (typeof pr === 'string') { owner = signal.owner; body = `Treg blocked requeue for PR #${pr}: ${signal.reason}`; }
      }
      if (!owner || !body || delivered.has(c.id) || attempted.has(c.id)) continue;
      attempted.add(c.id);
      let receipt: number | null | void;
      try { receipt = p.alert(c.id, owner, body); } catch { continue; }
      if (typeof receipt !== 'number' || !Number.isFinite(receipt)) continue;
      const receiptId = `${c.id}:alert-delivered`;
      const recorded = openCase(p.stateRoot, { domain: CASE_DOMAIN, id: receiptId, subject: 'Queue alert delivered', owner,
        slaMin: 60, by: p.by, why: 'Alert accepted', meta: { kind: 'alert-delivered', alertKey: c.id, receipt } }, p.now);
      if (recorded) moveCase(p.stateRoot, CASE_DOMAIN, receiptId, 'resolved', { by: p.by, why: 'Delivery recorded' }, p.now);
    }
  } finally { unlock(); }
}

/** POST-LAND-CORE-51893: count the un-judged lost cars in the train ledger tail BEFORE any patrol of this cycle runs —
 *  the cytokine demand must carry THIS cycle's antigens (the old pulse read the PREVIOUS cycle's result). Same candidate
 *  rule as the patrol (the latest serve-done that requeued each car), minus already-treated sources. 0 on unreadable input. */
export function countPrePatrolAntigens(p: { stateRoot: string; now: Date; policyDir?: string; trainLedger?: string }): number {
  try {
    const policyDir = p.policyDir ?? resolve(import.meta.dir, '../../../graphs/policies');
    const doc = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8')) as { queue_patrol?: { lookback_min?: unknown; tail_kb?: unknown } } & Record<string, unknown>;
    const qp = doc.queue_patrol;
    if (!qp || typeof qp.lookback_min !== 'number' || !Number.isFinite(qp.lookback_min) || typeof qp.tail_kb !== 'number') return 0;
    const ledgerFile = p.trainLedger ?? join(p.stateRoot, 'land-graph', 'train.jsonl');
    const lines = tailLines(ledgerFile, qp.tail_kb * 1024);
    if (!lines) return 0;
    const rows = lines.map(l => { try { const r = JSON.parse(l) as unknown; return r && typeof r === 'object' && !Array.isArray(r) ? r as Record<string, unknown> : null; } catch { return null; } });
    const nowMs = p.now.getTime();
    const sinceMs = nowMs - Math.max(1, qp.lookback_min) * 60_000;
    const treated = new Set(readCases(p.stateRoot, CASE_DOMAIN).filter(c => c.meta.outcome === 'success').map(c => c.id));
    const latest = new Map<number, number>();
    rows.forEach((r, i) => {
      if (r?.event !== 'train.serve-done' || !Array.isArray(r.cars) || typeof r.at !== 'string' || Date.parse(r.at) < sinceMs) return;
      for (const pr of r.cars as unknown[]) if (Number.isSafeInteger(pr)) latest.set(pr as number, i);
    });
    let count = 0;
    for (const [pr, i] of latest) {
      if (!((rows[i]!.requeued as unknown[]) ?? []).includes(pr)) continue;
      if (treated.has(`queue:${pr}:${String(rows[i]!.at)}`)) continue;
      count++;
    }
    return count;
  } catch { return 0; }
}

function tailLines(path: string, bytes: number): string[] | null {
  let buf: Buffer;
  try { buf = readFileSync(path); } catch { return null; }
  const cut = buf.length > bytes;
  const lines = buf.subarray(buf.length - Math.min(buf.length, bytes)).toString('utf8').split('\n');
  if (cut) lines.shift(); // a cut first line
  return lines.filter(l => l.trim());
}

/** Re-check and write in ONE queue-lock boundary (the serve's take · requeue hold the same lock; the serve writes its `train.take`
 *  ledger row BEFORE the take, so a car gone from the queue is always named by a later row): the car is still absent from the
 *  queue and no train row after the source names it (a take · compose · landing since the judgment) → prepend the line and read
 *  it back, all under the lock. raced = the train moved the car between the judgment and the write. */
export function lockedRequeue(queueFile: string, ledgerFile: string, source: string, pr: number, queueLine: string): { raced: string | null; error: string | null; readBack: boolean } {
  // the serve's own queue store and locks (`<queue>.lk` ⊕ the legacy `<queue>.lock` · flock(2) in-process, no flock binary)
  let raced: string | null = null;
  const later = new RegExp(`(^|[^0-9])${pr}([^0-9]|$)`, 'u');
  try {
    const held = fileQueueStore(queueFile).transact(before => {
      if (before.split('\n').some(l => l.trim() === String(pr) || l.trim().startsWith(`${pr}|`))) { raced = 'queued-before-write'; return undefined; }
      const ledger = readFileSync(ledgerFile, 'utf8').split('\n');
      const n = ledger.lastIndexOf(source);
      if (n < 0) { raced = 'source-unavailable'; return undefined; }
      if (ledger.slice(n + 1).some(l => later.test(l))) { raced = 'train-moved-before-write'; return undefined; }
      return `${queueLine}\n${before}`;
    });
    if (!held) return { raced: 'queue-busy', error: null, readBack: false };
  } catch (e) { return { raced: null, error: String(e instanceof Error ? e.message : e).slice(0, 200), readBack: false }; }
  if (raced) return { raced, error: null, readBack: false };
  let readBack = false;
  try { readBack = readFileSync(queueFile, 'utf8').split('\n').includes(queueLine); } catch { /* not read back */ }
  return readBack ? { raced: null, error: null, readBack } : { raced: null, error: 'read-back-missing', readBack };
}

/** PR numbers a train row names (cars · pr · skipped[].pr · landed …). */
function prsOf(row: Record<string, unknown>): Set<number> {
  const out = new Set<number>();
  const add = (v: unknown) => { if (Number.isSafeInteger(v) && (v as number) > 0) out.add(v as number); };
  add(row.pr);
  for (const k of ['cars', 'prs', 'landed', 'culprits', 'refused', 'requeued']) if (Array.isArray(row[k])) for (const v of row[k] as unknown[]) add(v);
  if (Array.isArray(row.skipped)) for (const s of row.skipped as unknown[]) if (s && typeof s === 'object') add((s as { pr?: unknown }).pr);
  return out;
}

export function runQueueImmunePatrol(p: QueueImmunePorts): QueueImmuneResult {
  const res: QueueImmuneResult = { recovered: [], refused: [], skipped: null };
  const attemptedAlerts = new Set<string>();
  const finish = (): QueueImmuneResult => { deliverPendingAlerts(p, attemptedAlerts); return res; };
  const policyDir = p.policyDir ?? resolve(import.meta.dir, '../../../graphs/policies');
  const doc = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8')) as { queue_patrol?: { lookback_min?: unknown; tail_kb?: unknown; owner?: unknown } } & Record<string, unknown>;
  const qp = doc.queue_patrol;
  if (!qp || typeof qp.lookback_min !== 'number' || !Number.isFinite(qp.lookback_min) || typeof qp.tail_kb !== 'number' || typeof qp.owner !== 'string') { res.skipped = 'invalid queue_patrol policy'; return finish(); }
  const memoryPolicy = loadMemoryPolicy(policyDir);
  const queueFile = p.queueFile ?? landTrainQueuePath(p.stateRoot);
  const ledgerFile = p.trainLedger ?? join(p.stateRoot, 'land-graph', 'train.jsonl');
  // An installed package verifies shipped vaccine proofs without a checkout (vaccine.ts replayVerifier).
  const verifyReplay = p.verifyReplay ?? replayVerifier(p.codeRoot ?? resolve(import.meta.dir, '../../..'));
  const lines = tailLines(ledgerFile, qp.tail_kb * 1024);
  if (!lines) { res.skipped = 'train ledger unreadable'; return finish(); }
  if (!existsSync(queueFile)) { res.skipped = 'queue unreadable'; return finish(); }
  try { res.recovered.push(...patrolStuckQueue(p, queueFile, ledgerFile)); }
  catch (e) { debug.log('guardian.immune', 'queue-stuck-unavailable', { error: String(e).slice(0, 200) }); }
  const rows = lines.map(l => { try { const r = JSON.parse(l) as unknown; return r && typeof r === 'object' && !Array.isArray(r) ? r as Record<string, unknown> : null; } catch { return null; } });
  const nowMs = p.now.getTime(); const sinceMs = nowMs - Math.max(1, qp.lookback_min) * 60_000;
  const cases = readCases(p.stateRoot, CASE_DOMAIN);
  const caseIds = new Set(cases.map(c => c.id));
  // Count attempts, including failed writes. Refusals and lock races never reached treatment.
  const attempts = cases.flatMap(c => {
    const at = Date.parse(c.detectedAt);
    const treatment = c.meta.treatment as Partial<Treatment> | undefined;
    if ((c.meta.outcome !== 'success' && c.meta.outcome !== 'failure') ||
        !(at >= sinceMs && at <= nowMs) || treatment?.action !== 'requeue' || typeof treatment.target !== 'string') return [];
    return [{ target: treatment.target, action: treatment.action }];
  });
  const treated = new Set(cases.filter(c => c.meta.outcome === 'success').map(c => c.id));
  // the latest serve-done naming each car is a candidate when it requeued it · a source already treated is re-judged (a later
  // landing records one refusal · it is never treated twice)
  const latest = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r?.event !== 'train.serve-done' || !Array.isArray(r.cars) || typeof r.at !== 'string' || Date.parse(r.at) < sinceMs) return;
    for (const pr of r.cars as unknown[]) if (Number.isSafeInteger(pr)) latest.set(pr as number, i);
  });
  const sources: Array<[number, number]> = [];
  for (const [pr, i] of latest) if (((rows[i]!.requeued as unknown[]) ?? []).includes(pr)) sources.push([pr, i]);
  for (const c of cases) {
    if (c.meta.outcome !== 'success') continue;
    const ev = c.meta.evidence as { line?: unknown } | undefined; const pr = Number((c.meta.signature as { target?: unknown } | undefined)?.target);
    const i = lines.findIndex(l => l === ev?.line);
    if (i >= 0 && !sources.some(([q, k]) => q === pr && k === i)) sources.push([pr, i]);
  }
  const treg = { policy: doc, owner: qp.owner };
  const memory = readMemory(p.stateRoot);
  let inTick = 0;
  const write = (id: string, subject: string, why: string, meta: Record<string, unknown>): void => {
    if (caseIds.has(id)) return;
    caseIds.add(id);
    const opened = openCase(p.stateRoot, { domain: CASE_DOMAIN, id, subject, owner: qp.owner as string, slaMin: 60, by: p.by, why, meta }, p.now);
    if (opened) moveCase(p.stateRoot, CASE_DOMAIN, id, 'resolved', { by: p.by, why }, p.now);
  };
  for (const [pr, i] of sources) {
    const line = lines[i]!; const row = rows[i]!; const id = `queue:${pr}:${String(row.at)}`;
    const already = treated.has(id);
    const later = rows.slice(i + 1);
    const inFlight = new Set<number>(later.some(r => r?.event === 'train.compose' && prsOf(r).has(pr)) ? [pr] : []);
    const queued = new Set(parseQueue(readFileSync(queueFile, 'utf8')).map(q => q.pr));
    const observation = observeRequeuedCar({ line, door: ledgerFile, queued: new Set(), inFlight: new Set() }, pr);
    if (!observation) continue;
    if (!already && inFlight.has(pr)) {
      res.refused.push({ pr, reason: 'in-flight' });
      write(`${id}:refused:in-flight`, `PR #${pr} 진행 중 — 처치 0`, 'car is in a train in flight', { signature: observation.signature, evidence: observation.evidence, decision: 'refused', reason: 'in-flight' });
      continue;
    }
    // any later train row naming the car (an intake skip · a park · a stack move) = the train owns it: not lost
    if (!already && later.some(r => r && prsOf(r).has(pr))) continue;
    const completionRows = lines.filter((_, k) => rows[k]?.event === 'train.serve-done' || rows[k]?.event === 'landed');
    const verdict = judgeQueueObservation({
      observation, memory, memoryPolicy, verifyReplay, now: nowMs,
      current: { queued, inFlight, completionRows },
      treg: { ...treg, target: { id: String(pr), classes: ['train-car'] }, action: { id: 'requeue', destructive: false }, priorInWindow: attempts, priorInTick: inTick },
    });
    if (verdict.kind === 'refused') {
      if (already && verdict.reason !== 'subsequently-landed' && verdict.reason !== 'superseded-completion') continue;
      res.refused.push({ pr, reason: verdict.reason });
      const refusalId = `${id}:refused:${verdict.reason}`;
      const { signal } = verdict;
      write(refusalId, `PR #${pr} requeue refused`, verdict.reason, {
        signature: observation.signature, evidence: observation.evidence, decision: 'refused', reason: verdict.reason,
        ...(signal && { signal }), ...(verdict.memorySignal && { memorySignal: true }),
      });
      continue;
    }
    if (already) continue; // one recovery per source row
    const note = `immune requeue: lost after train.serve-done ${String(row.at)}`;
    const queueLine = `${pr}|${note}`;
    let failure: string | null = null;
    const w = lockedRequeue(queueFile, ledgerFile, line, pr, queueLine);
    if (w.raced) { res.refused.push({ pr, reason: w.raced }); write(`${id}:refused:${w.raced}`, `PR #${pr} 재투입 거절`, w.raced, { signature: observation.signature, evidence: observation.evidence, decision: 'refused', reason: w.raced }); continue; }
    inTick++;
    failure = w.error;
    const verified = failure === null && w.readBack;
    const sha = (recall(observation.signature, memory, memoryPolicy, nowMs) as { row?: { body: { simReplaySha?: string } } }).row?.body.simReplaySha;
    const failureSignature = `${id}:failure`;
    const eventId = verified ? id : `${failureSignature}:${p.now.toISOString()}`;
    const memoryKey = signatureKey(observation.signature);
    const prior = cases.find(c => c.id === failureSignature);
    const meta = {
      failureSignature, memoryKey, memory: 'hit', llmCalls: 0,
      detectedAt: observation.evidence.observedAt,
      mttrMs: verified ? Math.max(0, nowMs - Date.parse(observation.evidence.observedAt)) : null,
      signature: observation.signature, treatment: { action: verdict.treatment.action, target: verdict.treatment.target, undo: verdict.treatment.undo },
      outcome: verified ? 'success' : 'failure', at: p.now.toISOString(), eventId, reason: 'requeued car left the lane queue',
      ...(sha ? { simReplaySha: sha } : {}), evidence: observation.evidence, decision: 'approved',
      requeueReceipt: { verified, pr, line: queueLine, queue: queueFile, ...(failure ? { error: failure } : {}) },
    };
    write(eventId, `PR #${pr} queue recovery`, verified ? `requeued · read back ${queueLine}` : `requeue not verified${failure ? ` (${failure})` : ''}`, meta);
    // Occurrences feed memory individually; this separate case owns the alert lifecycle.
    if (verified && prior && prior.state !== 'resolved') {
      moveCase(p.stateRoot, CASE_DOMAIN, failureSignature, 'resolved', { by: p.by, why: 'Retry readback verified' }, p.now);
    } else if (!verified && !prior) {
      openCase(p.stateRoot, { domain: CASE_DOMAIN, id: failureSignature,
        subject: `PR #${pr} queue recovery failure`, owner: p.supervisor ?? qp.owner, slaMin: 60,
        by: p.by, why: 'Requeue readback failed', meta: { kind: 'failure-signature', memoryKey, failureSignature } }, p.now);
    }
    if (verified) res.recovered.push(pr); else res.refused.push({ pr, reason: 'requeue-unverified' });
  }
  return finish();
}
