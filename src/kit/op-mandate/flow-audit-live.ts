// kit/op-mandate/flow-audit-live — OP-ELAN-IDLE-HAND-AUDIT: the flow audit's doors and its live facts (one call per CEO tick ·
// src/kit/op-mandate/live.ts runCeoTick). Orders go through the policy's order door (installed eln · rc and msg id on the row) · the
// acts through kit/elan-organ/act-doors (coordinator-authority.yaml organs.op · hourly cap · undo file first · act ledger
// <state>/elan/organs/op/acts.jsonl). Live by default (no shadow mode) · `door: null` = plan only (nothing written).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadActDoors, runActDoor, type ActPort } from '../elan-organ/act-doors.js';
import { flowAudit, loadFlowAudit, type FlowAuditPolicy, type FlowFacts, type FlowMerge, type FlowRow } from './flow-audit.js';

export type FlowDoor = (argv: readonly string[]) => { rc: number | null; out: string };
export const flowLedgerPath = (root: string, p: FlowAuditPolicy): string => join(root, p.ledger);
export function readFlowRows(root: string, p: FlowAuditPolicy): FlowRow[] {
  const f = flowLedgerPath(root, p);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as FlowRow]; } catch { return []; } });
}

/** One audit: plan (pure) → orders through `door` → acts through their act doors → one ledger row. */
export function runFlowAudit(o: { readonly root: string; readonly nowMs: number; readonly version: string; readonly facts: FlowFacts; readonly door: FlowDoor | null;
  /** door id → the act's port (op-fallback-assign = the claim-for door · op-rail-now = rail.now emit) */
  readonly ports: Readonly<Record<string, ActPort>>; readonly policy?: FlowAuditPolicy; readonly authorityPath?: string }): FlowRow {
  const p = o.policy ?? loadFlowAudit();
  const prev = readFlowRows(o.root, p);
  const row = flowAudit({ facts: o.facts, policy: p, prev, nowMs: o.nowMs });
  if (!o.door) return row;
  for (const x of row.orders) {
    const r = o.door(x.argv);
    x.rc = r.rc;
    const id = /#(\d+)/u.exec(r.out)?.[1];
    if (r.rc === 0 && id) x.msgId = Number(id);
  }
  const doors = loadActDoors('op', ...(o.authorityPath ? [o.authorityPath] : []));
  for (const a of row.acts) {
    const d = doors.find(x => x.id === a.door); const port = o.ports[a.door];
    if (!d || !port) { a.acted = 0; a.refused = a.items.length; continue; }
    const version = a.door === p.install.door ? 'rail.now' : o.version;
    const r = runActDoor({ stateRoot: o.root, organ: 'op', door: d, items: a.items.map(i => ({ ...i, version })), port, now: new Date(o.nowMs) });
    a.acted = r.acted.filter(x => x.ok).length; a.refused = r.acted.length - a.acted;
  }
  const f = flowLedgerPath(o.root, p);
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, `${JSON.stringify(row)}\n`);
  return row;
}

/** the git log argv for the merges on `main` the install lacks (first parent · a merge commit's paths against its first parent) */
export const mergeLogArgs = (installed: string, sinceIso: string, main = 'origin/main'): string[] =>
  ['log', '--first-parent', '--diff-merges=first-parent', '--name-only', '--format=%x1e%H%x09%cI%x09%s', `--since=${sinceIso}`, `${installed}..${main}`];

/** pure: the output of mergeLogArgs → merges (newest first). */
export function parseMergeLog(out: string): FlowMerge[] {
  return out.split('\x1e').map(b => b.trim()).filter(Boolean).flatMap(b => {
    const [head, ...paths] = b.split('\n');
    const [sha, at, ...subject] = (head ?? '').split('\t');
    const atMs = Date.parse(at ?? '');
    return sha && /^[0-9a-f]{7,40}$/u.test(sha) && Number.isFinite(atMs) ? [{ sha, atMs, subject: subject.join('\t'), paths: paths.map(x => x.trim()).filter(Boolean) }] : [];
  });
}

/** pure: `eln work workers --json` → idle assignable seats in assign order (null = no answer or a source the census could not read). */
export function idleSeatsFromCensus(c: unknown): string[] | null {
  const x = c as { assignable?: { id?: string; seat?: string | null }[]; sourceErrors?: unknown[] } | null;
  if (!x || !Array.isArray(x.assignable) || (Array.isArray(x.sourceErrors) && x.sourceErrors.length)) return null;
  return x.assignable.map(p => String(p.seat ?? p.id ?? '')).filter(Boolean);
}

/** pure: DSP claim ledger rows (steward/work-next.jsonl tail) → claims. */
export function claimsFromWorkNext(rows: readonly Record<string, unknown>[]): NonNullable<FlowFacts['claims']> {
  return rows.flatMap(r => { const atMs = Date.parse(String(r.at ?? '')); return typeof r.seat === 'string' && Number.isFinite(atMs) ? [{ seat: r.seat, atMs, outcome: String(r.outcome ?? '') }] : []; });
}
