// JUDGE-E4-COMMAND-FROM-CONTRACT — a yellow cell whose evidence command does not resolve (none declared, or the declared one is
// outside the allow-list: `bun bin/elanous.mjs sim run …`, `--seeds`, `-t …`) gets the command its own contract's CORE rows prove:
// the first registered core sim scene (never the shared BUILD-SIM-DEVICE row), else the core test files the E4 tree holds. Edge rows
// never stand in — a sign on evidence that does not prove a core claim is no sign (OP 12-17 09:3x). One door fills it (release
// checklist contract-intake --e4-command · undo row first, the replaced command kept in it); the judge butler only reads doneProof
// (evidenceCommandOf) — the derivation lives here and nowhere else. No core proof runnable → none `core-proof-absent` (the cell stays
// [judge-sign-blocked core-proof-absent] until its scene ships). The command is spelled by the allow-list's own builders.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GoalContract } from '../goal-contract/index.js';
import { evidenceCommandResolution } from '../../release-loop/checklist.js';
import { parseEvidenceRunCommand, simRunEvidenceCommand, testEvidenceCommand } from '../../release-loop/checklist-evidence-run.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { failingFile } from '../failure-inbox/close-evidence.js';

type ProofRow = { readonly id?: string; readonly proof?: { readonly kind?: string; readonly ref?: string } };
const DEVICE_ROW = /\/BUILD-SIM-DEVICE$/u;

export type E4Derived =
  | { readonly outcome: 'derived'; readonly command: string; readonly universe: 'sim' | 'test'; readonly from: string }
  | { readonly outcome: 'none'; readonly reason: string };

export const CORE_PROOF_ABSENT = 'core-proof-absent';
/** The E4 command the contract's CORE proof rows name — validated by the same allow-list the run path uses.
 *  `exists` = the E4 run's own tree (release-checklist-read-cli evidenceTreeHas), never the installed package. */
export function contractEvidenceCommand(cellId: string, contract: unknown, exists: (repoRel: string) => boolean,
  parse: (command: string) => { argv: string[] } | { refused: string } = parseEvidenceRunCommand): E4Derived {
  const c = contract as Partial<GoalContract> | null | undefined;
  const redFile = c?.red_test && failingFile({ kind: 'main-red', ref: c.red_test });
  if (redFile && exists(redFile)) {
    const command = testEvidenceCommand([redFile]);
    if (!('refused' in parse(command))) return { outcome: 'derived', command, universe: 'test', from: `red test ${redFile}` };
  }
  const rows: ProofRow[] = (Array.isArray(c?.core) ? c!.core : []) as ProofRow[];
  if (!rows.length) return { outcome: 'none', reason: `${CORE_PROOF_ABSENT}: no core proof rows` };
  const unregistered: string[] = [];
  for (const row of rows) {
    const ref = row.proof?.kind === 'sim' ? row.proof.ref : undefined;
    if (!ref || DEVICE_ROW.test(ref)) continue;
    const command = simRunEvidenceCommand(ref, cellId);
    if (!('refused' in parse(command))) return { outcome: 'derived', command, universe: 'sim', from: `${row.id ?? '?'} sim ${ref}` };
    unregistered.push(ref);
  }
  // a core scene the registry lacks is the claim's own proof missing — a test file never stands in for it (r1b must)
  if (unregistered.length) return { outcome: 'none', reason: `${CORE_PROOF_ABSENT}: core scene not registered ${[...new Set(unregistered)].join(' ')}` };
  const tests = [...new Set(rows.filter(r => r.proof?.kind === 'test' && r.proof.ref && exists(r.proof.ref)).map(r => r.proof!.ref!))];
  if (tests.length) {
    const command = testEvidenceCommand(tests);
    if (!('refused' in parse(command))) return { outcome: 'derived', command, universe: 'test', from: `core test ${tests.join(' ')}` };
  }
  return { outcome: 'none', reason: `${CORE_PROOF_ABSENT}: no runnable core proof row` };
}

export interface E4Row { readonly id: string; readonly outcome: 'has-command' | 'derived' | 'none'; readonly command?: string; readonly from?: string; readonly reason?: string }
type E4Cell = Pick<ChecklistItem, 'id' | 'status'> & Partial<Pick<ChecklistItem, 'title' | 'doneCriterion' | 'doneProof' | 'contract'>>;

/** Yellow cells with a contract: already resolving (left alone) · derived · none (with why). */
export function e4CommandBoard(items: readonly E4Cell[], exists: (repoRel: string) => boolean,
  parse?: (command: string) => { argv: string[] } | { refused: string }): E4Row[] {
  const out: E4Row[] = [];
  for (const i of items) {
    if (i.status !== 'yellow' || !i.contract) continue;
    if (evidenceCommandResolution(i).command) { out.push({ id: i.id, outcome: 'has-command' }); continue; }
    // a live / ops-synthetic declaration is a person's or the judge's to change — never rewritten into a test-universe command
    const universe = i.doneProof?.universe?.trim();
    if (universe && universe !== 'sim' && universe !== 'test') { out.push({ id: i.id, outcome: 'none', reason: `declared universe ${universe} — left to its owner` }); continue; }
    const d = contractEvidenceCommand(i.id, i.contract, exists, parse);
    out.push(d.outcome === 'derived' ? { id: i.id, outcome: 'derived', command: d.command, from: d.from } : { id: i.id, outcome: 'none', reason: d.reason });
  }
  return out;
}

export const e4UndoPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'brd', 'e4-command-intake.jsonl');
type DoneProof = { universe: string; command: string } | null;
export interface E4UndoRow { readonly version: string; readonly cell: string; readonly before: DoneProof; readonly after: DoneProof }

export interface E4CommandRun {
  readonly version: string; readonly items: readonly E4Cell[]; readonly stateRoot: string; readonly actor: string; readonly now: Date;
  readonly cells?: readonly string[]; readonly apply: boolean; readonly undo: boolean; readonly max: number;
  readonly exists: (repoRel: string) => boolean;
  readonly set: (id: string, patch: { doneProof: DoneProof }) => void;
  readonly read: (id: string) => Partial<Pick<ChecklistItem, 'doneProof'>> | undefined;
  readonly parse?: (command: string) => { argv: string[] } | { refused: string };
}
export interface E4CommandOut { readonly version: string; readonly rows: E4Row[]; readonly applied: string[]; readonly capped: number; readonly failed: Record<string, string>; readonly reverted?: string[]; readonly changed?: string[]; readonly exitCode: 0 | 1 }

const sameProof = (a: DoneProof | undefined, b: DoneProof | undefined): boolean => (a?.command ?? null) === (b?.command ?? null) && (a?.universe ?? null) === (b?.universe ?? null);

/** dry-run · apply (undo row first, ≤ max) · undo (only cells still holding the command this door wrote). */
export function runE4Command(r: E4CommandRun): E4CommandOut {
  const items = r.cells?.length ? r.items.filter(i => r.cells!.includes(i.id)) : r.items;
  const file = e4UndoPath(r.stateRoot);
  if (r.undo) {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const rows = text.split('\n').filter(Boolean).map(l => JSON.parse(l) as E4UndoRow).filter(x => x.version === r.version);
    const reverted: string[] = []; const changed: string[] = [];
    for (const id of r.cells ?? []) {
      const row = rows.filter(x => x.cell === id).at(-1);
      if (!row) continue;
      if (!sameProof(r.read(id)?.doneProof as DoneProof | undefined, row.after)) { changed.push(id); continue; }
      r.set(id, { doneProof: row.before }); reverted.push(id);
    }
    return { version: r.version, rows: [], applied: [], capped: 0, failed: {}, reverted, changed, exitCode: changed.length ? 1 : 0 };
  }
  const rows = e4CommandBoard(items, r.exists, r.parse);
  const applied: string[] = []; const failed: Record<string, string> = {}; let capped = 0;
  if (r.apply) {
    for (const row of rows) {
      if (row.outcome !== 'derived') continue;
      if (applied.length >= r.max) { capped++; continue; }
      const before = (r.read(row.id)?.doneProof as DoneProof | undefined) ?? null;
      const after = { universe: row.command!.startsWith('eln sim') ? 'sim' : 'test', command: row.command! };
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${JSON.stringify({ at: r.now.toISOString(), kind: 'e4-command', by: r.actor, version: r.version, cell: row.id, before, after, from: row.from })}\n`);
      try { r.set(row.id, { doneProof: after }); applied.push(row.id); } catch (e) { failed[row.id] = (e as Error).message.split('\n')[0]!; }
    }
  }
  return { version: r.version, rows, applied, capped, failed, exitCode: Object.keys(failed).length ? 1 : 0 };
}

export function formatE4Command(o: E4CommandOut): string {
  if (o.reverted) return `contract-intake --e4-command undo ${o.version} · 되돌림 ${o.reverted.length}${o.changed?.length ? ` · 그 뒤 바뀜(안 건드림) ${o.changed.join(' ')}` : ''}`;
  const n = (k: E4Row['outcome']) => o.rows.filter(x => x.outcome === k).length;
  return [`contract-intake --e4-command ${o.version} · 계약 있는 노랑 ${o.rows.length} · 명령 있음 ${n('has-command')} · 도출 ${n('derived')} · 도출 불가 ${n('none')} · 붙임 ${o.applied.length}${o.capped ? ` · 상한 넘어 다음 차례 ${o.capped}` : ''}`,
    ...o.rows.filter(x => x.outcome === 'derived').map(x => `  ${o.applied.includes(x.id) ? '✓' : '·'} ${x.id}: ${x.command}  (${x.from})`),
    ...o.rows.filter(x => x.outcome === 'none').map(x => `  – ${x.id}: ${x.reason}`),
    ...Object.entries(o.failed).map(([id, why]) => `  ✗ ${id}: ${why}`)].join('\n');
}
