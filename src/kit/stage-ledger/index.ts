// kit/stage-ledger — STAGE-LEDGER-1TO1 (대표 11-30 20:4x «제안대로 + 해소 활동»): one ledger · one door · one owner per stage
// (supply · assign · implement · pregate · review · judge · land · rail). The general form of HAND-CONTRACT §4's event ledger:
// every write to a stage's truth is a REQUEST at the owner's door (actor · reason · approval) → its EXECUTION → its RESULT;
// side doors are requests too. Stages declare themselves in graphs/policies/stage-ledger/<stage>.yaml (owner · door · paths ·
// stage rules) — the kit owns the row shape, the append, the read and the projection; the stage owns its rules.
// First stages: assign (ASSIGN-ONE-DOOR · ./assign.ts) · rail (RAIL-ACTOR-LEDGER — same interface, integrated later).
//
// 세 얼굴: 관측 = `<stateRoot>/stage-ledger/<stage>.jsonl` (kit/audit-ledger: fsync · rotation · schema tag) ⊕ projectStage
//          (one line per request: path · actor · reason · outcome) / 판단 근거 = the stage YAML (paths · rules) / 수복과 인계 =
//          a write failure never blocks the stage's own write (fail-soft · `elanous logs --category kit.audit-ledger`); a refused
//          request is a row too (who asked · why it was refused).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { appendAuditSafe, readAuditTail } from '../audit-ledger/index.js';
import { assertNotTestWritingOps } from '../../instance/test-write-guard.js';

export const STAGE_SCHEMA = 'stage-ledger/1';
/** request = asked at the door · exec = the owner started it · result = done / refused / lost · event = a fact for the owner
 *  (a vacancy · a moved writer) that asks it to act. */
export type StagePhase = 'request' | 'exec' | 'result' | 'event';
export type StageOutcome = 'done' | 'refused' | 'lost' | 'same';

export interface StageRow {
  readonly schema?: string; readonly ts?: string;
  readonly stage: string;
  /** The request id (one request = its request ⊕ exec ⊕ result rows share it) · an event has its own id. */
  readonly id: string;
  readonly phase: StagePhase;
  readonly at: string;
  /** Who asked (seat / loop agent address) — never empty. */
  readonly actor: string;
  readonly reason: string;
  /** The side door it came through (the stage YAML's path id). */
  readonly path: string;
  /** What it is about (a cell id · a host · a PR). */
  readonly subject: string;
  /** Whose word allowed it (OP · 대표 · a decision id) — absent = the door's own rule. */
  readonly approval?: string;
  readonly outcome?: StageOutcome;
  /** Stage fields (from · to · version · kind …). */
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface StagePath { readonly id: string; readonly match?: Readonly<Record<string, unknown>> }
export interface StagePolicyBase { readonly stage: string; readonly owner: string; readonly door: string; readonly paths: readonly StagePath[]; readonly doc: Readonly<Record<string, unknown>> }

const STAGE_RE = /^[a-z][a-z0-9-]{0,30}$/u;
const ADDRESS = /^[A-Z][A-Z0-9_-]{0,63}$/u;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function stageLedgerPath(stateRoot: string, stage: string): string {
  if (!STAGE_RE.test(stage)) throw new Error(`stage ${JSON.stringify(stage)} is not a slug`);
  return join(stateRoot, 'stage-ledger', `${stage}.jsonl`);
}
export const stagePolicyPath = (stage: string, root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'stage-ledger', `${stage}.yaml`);

/** Parse the shared head of a stage YAML (version 1 · stage · owner · door · paths). errors non-empty = refused. */
export function parseStagePolicy(doc: unknown, stage: string): { policy: StagePolicyBase | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(doc)) return { policy: null, errors: [`stage-ledger/${stage}: not a mapping`] };
  if (doc.version !== 1) errors.push('version: must be 1');
  if (doc.stage !== stage) errors.push(`stage: must be ${stage}`);
  const owner = typeof doc.owner === 'string' ? doc.owner.trim().toUpperCase() : '';
  const door = typeof doc.door === 'string' ? doc.door.trim().toUpperCase() : '';
  if (!ADDRESS.test(owner)) errors.push('owner: an address');
  if (!ADDRESS.test(door)) errors.push('door: an address');
  if (owner && door && owner !== door) errors.push(`door: ${door} must be the owner ${owner} (one stage · one door · one owner)`);
  const paths: StagePath[] = [];
  const raw = Array.isArray(doc.paths) ? doc.paths : [];
  for (const [i, p] of raw.entries()) {
    if (!isObj(p) || typeof p.id !== 'string' || !STAGE_RE.test(p.id)) { errors.push(`paths[${i}]: id a lower-case word`); continue; }
    if (paths.some(x => x.id === p.id)) { errors.push(`paths[${i}]: ${p.id} twice`); continue; }
    paths.push({ id: p.id, ...(isObj(p.match) ? { match: p.match } : {}) });
  }
  if (!paths.length) errors.push('paths: at least one');
  else if (paths[paths.length - 1]!.match) errors.push('paths: the last row is the catch-all (no match)');
  return errors.length ? { policy: null, errors } : { policy: { stage, owner, door, paths, doc }, errors };
}

export function loadStagePolicy(stage: string, root?: string): { policy: StagePolicyBase | null; errors: string[] } {
  const path = stagePolicyPath(stage, root);
  if (!existsSync(path)) return { policy: null, errors: [`${path}: missing`] };
  try { return parseStagePolicy(parse(readFileSync(path, 'utf8')), stage); }
  catch (e) { return { policy: null, errors: [`${path}: ${e instanceof Error ? e.message : String(e)}`] }; }
}

/** The first path whose `match` fits the request facts (each key: a list = the fact is one of them · a scalar = equal). */
export function pathOf(paths: readonly StagePath[], facts: Readonly<Record<string, unknown>>): string {
  for (const p of paths) {
    if (!p.match) return p.id;
    const fits = Object.entries(p.match).every(([k, want]) => {
      const got = facts[k];
      if (Array.isArray(want)) return typeof got === 'string' && want.map(w => String(w).toUpperCase()).includes(got.toUpperCase()) || want.includes(got as never);
      return got === want;
    });
    if (fits) return p.id;
  }
  return paths[paths.length - 1]?.id ?? 'other';
}

let seq = 0;
export const requestId = (stage: string, now: Date): string => `${stage}-${now.getTime().toString(36)}-${process.pid.toString(36)}-${(seq++).toString(36)}`;

/** Append one row (fail-soft: false = not written · logged by the audit kit). Refuses a row with no actor or no reason. */
export function appendStage(stateRoot: string, row: StageRow): boolean {
  if (!row.actor?.trim() || !row.reason?.trim()) return false;
  try {
    const path = stageLedgerPath(stateRoot, row.stage);
    assertNotTestWritingOps(path, `append the ${row.stage} stage ledger`);
    return appendAuditSafe(path, STAGE_SCHEMA, row as unknown as Record<string, unknown>);
  }
  catch { return false; }
}

export function readStage(stateRoot: string, stage: string, limit = 5000): StageRow[] {
  try { return readAuditTail<StageRow>(stageLedgerPath(stateRoot, stage), limit).filter(r => r && r.stage === stage && typeof r.id === 'string'); }
  catch { return []; }
}

/** One line per request (request ⊕ its exec / result rows) — the stage's projection. Events are listed apart. */
export interface StageLine { readonly id: string; readonly path: string; readonly actor: string; readonly reason: string; readonly subject: string; readonly at: string;
  readonly approval?: string; readonly outcome?: StageOutcome; readonly doneAt?: string; readonly meta: Readonly<Record<string, unknown>> }
export function projectStage(rows: readonly StageRow[]): { lines: StageLine[]; events: StageRow[] } {
  const by = new Map<string, StageLine>();
  const events: StageRow[] = [];
  for (const r of rows) {
    if (r.phase === 'event') { events.push(r); continue; }
    const prev = by.get(r.id);
    if (r.phase === 'request' || !prev) {
      by.set(r.id, { id: r.id, path: r.path, actor: r.actor, reason: r.reason, subject: r.subject, at: r.at, ...(r.approval ? { approval: r.approval } : {}),
        ...(r.outcome ? { outcome: r.outcome, doneAt: r.at } : {}), meta: { ...(prev?.meta ?? {}), ...(r.meta ?? {}) } });
      continue;
    }
    by.set(r.id, { ...prev, ...(r.outcome ? { outcome: r.outcome, doneAt: r.at } : {}), meta: { ...prev.meta, ...(r.meta ?? {}) } });
  }
  return { lines: [...by.values()], events };
}

/** Requests by path (the «옆문 사용» count the 21:00 retro table shows). */
export function pathCounts(lines: readonly StageLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) out[l.path] = (out[l.path] ?? 0) + 1;
  return out;
}
