// SIM-WORLD supervisors · UX-MAIL-374577 (BRD mail#374577 · PR 트리아지 D — 주인 판단이 필요한 PR 7건).
// The cell's owner judgment replayed as evidence: the land ledger's verdict rows (the same rows the triage reads,
// kit/elan-organ/sources.ts landLedgerRefusedRows) decide which PRs still refuse, and each of the 7 dispositions is
// checked against the current git-facts fixture — resolved PRs are never re-filed into owner work, and the one open PR
// whose triage-time red has no checks or reviews on the current head re-gates to the BRD loop instead of a new repair cell.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { landLedgerRefusedRows, type RefusedRow } from '../../../kit/elan-organ/sources.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

interface TriageRow { pr: number; cell: string; triage: string }
interface NowState { pr: number; state: 'merged' | 'closed-unmerged' | 'open'; checks: number; reviews: number }
interface Fixture { mail: number; regateRoute: string; supersededBy: Record<string, number>; rows: TriageRow[]; now: NowState[] }
const fixture = (parse(readFileSync(new URL('../../worlds/packs/supervisors/UX-MAIL-374577.yaml', import.meta.url), 'utf8')) as { fixture: Fixture }).fixture;

interface VerdictRow { pr: number; event: string; action?: string; at: string; head?: string; cls?: string; why?: string; next?: { owner: string }; synthetic?: boolean }
const head40 = (s: string): string => s.padEnd(40, '0');
// Insertion order = verdict order (the parser is latest-wins). Mirrors the 12-14 triage facts: 6 of the 7 rows resolved,
// #45593 still refusing since 12-12 with its red-at-head row the latest verdict on it.
const BASE_LEDGER: readonly VerdictRow[] = [
  { pr: 45031, event: 'decision', action: 'refuse', at: '2026-12-11T10:05:00Z', head: head40('8dc599f1d096'), cls: 'merge-conflict', why: 'conflict with main', next: { owner: 'WIN-ONBOARD' } },
  { pr: 45031, event: 'decision', action: 'retract', at: '2026-12-14T12:01:00Z', why: 'closed unmerged' },
  { pr: 45514, event: 'refused', at: '2026-12-12T09:10:00Z', cls: 'no-rule', why: 'no rule matched', next: { owner: 'BRD' } },
  { pr: 45514, event: 'landing', at: '2026-12-13T01:44:00Z', head: head40('7a7a721b68a5') },
  { pr: 45580, event: 'refused', at: '2026-12-12T10:20:00Z', cls: 'no-rule', why: 'no rule matched', next: { owner: 'BRD' } },
  { pr: 45580, event: 'landed', at: '2026-12-13T17:28:00Z', head: head40('e1331dda05a9') },
  { pr: 45593, event: 'refused', at: '2026-12-12T11:00:00Z', head: head40('2d5cf27ae49d'), cls: 'pregate-red', why: 'changed-tsc red at head', next: { owner: 'BRD' } },
  { pr: 45593, event: 'refused', at: '2026-12-14T15:06:00Z', head: head40('2d5cf27ae49d'), cls: 'pregate-red', why: 'red-at-head triage row', next: { owner: 'BRD' } },
  { pr: 45666, event: 'refused', at: '2026-12-12T12:00:00Z', head: head40('d94e37663eb8'), cls: 'merge-conflict', why: 'conflict with main', next: { owner: 'DESIGN' } },
  { pr: 45666, event: 'decision', action: 'supersede', at: '2026-12-13T11:49:00Z', why: 'salvage #45672 carries the cell' },
  { pr: 45672, event: 'refused', at: '2026-12-12T12:30:00Z', head: head40('83d6d17cf308'), cls: 'merge-conflict', why: 'conflict with main', next: { owner: 'DESIGN' } },
  { pr: 45672, event: 'landing', at: '2026-12-13T11:49:30Z', head: head40('83d6d17cf308') },
  { pr: 45711, event: 'refused', at: '2026-12-12T13:00:00Z', cls: 'no-rule', why: 'no rule matched', next: { owner: 'BRD' } },
  { pr: 45711, event: 'landed', at: '2026-12-14T12:22:00Z', head: head40('8d60092dc1b5') },
  { synthetic: true, pr: 424242, event: 'refused', at: '2026-12-14T15:00:00Z', cls: 'synthetic-rows-are-skipped' },
];

interface Disposition { pr: number; cell: string; action: 'none' | 're-gate' | 'repair'; kind: 'landed' | 'superseded' | 'retracted' | 'open'; route?: string }
/** The owner judgment: current git facts decide — resolved PRs get no owner work, an open PR with stale red evidence re-gates. */
function dispositions(rows: readonly TriageRow[]): Disposition[] {
  return rows.map(row => {
    const cur = fixture.now.find(n => n.pr === row.pr);
    if (!cur) return { pr: row.pr, cell: row.cell, action: 'repair', kind: 'open' }; // unobserved state → an owner must look, never silent
    if (cur.state === 'merged') return { pr: row.pr, cell: row.cell, action: 'none', kind: 'landed' };
    if (cur.state === 'closed-unmerged') {
      const salvage = fixture.supersededBy[String(row.pr)];
      return salvage
        ? { pr: row.pr, cell: row.cell, action: 'none', kind: 'superseded' }
        : { pr: row.pr, cell: row.cell, action: 'none', kind: 'retracted' };
    }
    const stale = cur.checks === 0 && cur.reviews === 0;
    return stale
      ? { pr: row.pr, cell: row.cell, action: 're-gate', kind: 'open', route: fixture.regateRoute }
      : { pr: row.pr, cell: row.cell, action: 'repair', kind: 'open' };
  });
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-MAIL-374577',
  title: 'PR triage D: verdict rows keep only the truly refused PR, resolved PRs are never re-filed, the stale open PR re-gates to the BRD loop',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'sim-ux-mail-374577-'));
    try {
      const writeLedger = (rows: readonly VerdictRow[]): void => {
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        const body = [...rows.map(r => JSON.stringify(r)), '', '{torn-line-not-json'].join('\n');
        writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), `${body}\n`);
      };
      writeLedger(BASE_LEDGER);
      const refused = landLedgerRefusedRows(root);
      if (typeof refused === 'string') return fail('ledger-refused-unreadable', refused);
      const front: RefusedRow | undefined = refused[0];
      if (refused.length !== 1 || !front || front.pr !== 45593 || front.cls !== 'pregate-red'
        || front.since !== '2026-12-12T11:00:00Z' || front.at !== '2026-12-14T15:06:00Z'
        || front.nextOwner !== 'BRD' || !front.why)
        return fail('refused-set-mismatch', refused);
      const judged = dispositions(fixture.rows);
      const none = judged.filter(d => d.action === 'none');
      const regate = judged.filter(d => d.action === 're-gate');
      const repair = judged.filter(d => d.action === 'repair');
      if (judged.length !== fixture.rows.length || repair.length !== 0
        || none.length !== 6 || regate.length !== 1 || regate[0]?.pr !== 45593 || regate[0]?.route !== fixture.regateRoute)
        return fail('disposition-table-mismatch', judged);
      const kindCount: Record<string, number> = {};
      for (const d of none) kindCount[d.kind] = (kindCount[d.kind] ?? 0) + 1;
      if (kindCount.landed !== 4 || kindCount.retracted !== 1 || kindCount.superseded !== 1)
        return fail('resolved-kind-mismatch', kindCount);
      // re-filing a resolved PR emits no owner work — its disposition stays «landed/none»
      const refiled = dispositions([...fixture.rows, { pr: 45514, cell: 'WIN-DESKTOP-UPDATE-FEED-NO-WIN', triage: 're-filed' }]);
      const again = refiled.find(d => d.pr === 45514);
      if (refiled.length !== fixture.rows.length + 1 || !again || again.action !== 'none' || again.kind !== 'landed')
        return fail('resolved-pr-re-filed', refiled);
      // the ledger's refused front and the re-gate judgment are the same single PR
      if (JSON.stringify(refused.map(r => r.pr)) !== JSON.stringify(regate.map(d => d.pr)))
        return fail('refused-vs-regate', { refused: refused.map(r => r.pr), regate: regate.map(d => d.pr) });
      ctx.recorder.event('ux.mail.triage', { mail: fixture.mail, resolved: none.length, regate: regate.map(d => d.pr), refused: refused.map(r => r.pr) });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
