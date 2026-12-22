// SIM-WORLD supervisors · HAND-DONE-AUTO-REPORT (대표 12-01 06:3x «손들도 작업 완성 후 자동 보고 메시지 시스템 · CC 손들이 지금 놀고
// 있다»). The live replay: HAND-CC-1/2 started the remote pregate in the background and idled 10–20 min «I will report to DSP
// when it ends» — the report reached DSP only if the hand remembered to write mail.
// Per seed (ctx.seed … ctx.seed+4: the host · how the hand is tied to the cell), on the REAL ledger (SQLite · a fresh root per
// case) with the REAL pregateEnd (kit/work-pull/pregate-report) · REAL appendEvidenceLine · REAL prNamesCell:
//   R1 pregate PASS → one report mail to the hand in the fixed form «[손 완료] <자리> · <칸> · PR #N · pregate PASS(호스트) ·
//      영수 <경로> · 다음: 착지 대기» · one wake · one hand/done fact (seat · cell · PR · head · receipt) · `pr:<N>` evidence on
//      the cell (the WIP-autopark kit's form) · the «손 전환 지연» KPI link (handDoneHandoffs) reads one hand-off
//   R2 a second PASS on the same head → the evidence line is not duplicated
//   R3 pregate RED → one report mail «[손 pregate RED] … 실패 <step> …» · one wake · no hand/done · no evidence
//   R4 a seat without a cell for the PR (a judge pregating someone else's PR) → nothing written, nothing mailed
//   R5 a judge holding exactly one cell, pregating someone else's PR the snapshot knows → nothing (no one-cell fallback)
// Engine legacy = the hand is the cell's owner · graph = the hand is the writer of a coordinator-held cell (the board walk's
// claim form). Expected values are literals or come from how the world was built.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, appendEvidenceLine, listChecklist, setItem, setWriterIf } from '../../../release-loop/checklist.js';
import { handDoneHandoffs, pregateEnd, type PregateReportPorts } from '../../../kit/work-pull/pregate-report.js';
import { prNamesCell } from '../../../steward/space/cell-wait.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HAND = 'HAND-91'; // the live HAND-CC-1 (a fresh universe declares only legacy-form seat names)
const PR = 41090;
const HEAD = '5e1f0c2a9b7d4e6f8a0b1c2d3e4f5a6b7c8d9e0f';
const CELL = 'HAND-DONE-CELL';
const V = '9.9.1';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

interface World {
  readonly mails: Array<{ from: string; to: string; kind: string; body: string; refs: string[] }>;
  readonly wakes: string[];
  readonly facts: Record<string, unknown>[];
  readonly ports: PregateReportPorts;
}

function world(root: string, engine: string, byTitle: boolean, nowMs: number): World {
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root, 'programmatic');
  addItem(V, { id: CELL, title: 'hand done auto report', priority: 'P1', doneCriterion: 'E4' });
  addItem(V, { id: 'OTHER-CELL', title: 'another held cell', priority: 'P2', doneCriterion: 'x' });
  if (engine === 'graph') {
    setItem(V, CELL, { owner: 'OP' }, 'sim');
    if (setWriterIf(V, CELL, { expectedOwner: 'OP', expectedWriter: null, to: HAND, actor: HAND, reason: 'sim claim' }).outcome !== 'swapped') throw new Error('writer seed');
  } else {
    setItem(V, CELL, { owner: HAND }, 'sim');
    setItem(V, 'OTHER-CELL', { owner: 'OP' }, 'sim');
  }
  const prView = { number: PR, head: HEAD, branch: 'hand-91/hand-done', title: `feat: hand done (${CELL})`, draft: false };
  const w: World = {
    mails: [], wakes: [], facts: [],
    ports: {
      cellFacts: (seat) => {
        const held = listChecklist(V).items.filter((c) => c.status === 'yellow' && ((c.owner ?? '').toUpperCase() === seat || (c as { writer?: { seat?: string } }).writer?.seat?.toUpperCase() === seat)).map((c) => c.id);
        // d5f918e265 enforces WIP-1 at the claim door. Replay the historical multi-hold
        // snapshot at the cellFacts port while keeping real evidence writes on the board.
        held.push('OTHER-CELL');
        // byTitle: the PR snapshot names the cell · else the hand's own-PR cells (seat-wip ownPrCells) carry it
        return { version: V, ownPrCells: byTitle ? [] : held.filter((id) => id === CELL).map((cell) => ({ pr: PR, cell })), held, namedByPr: byTitle ? held.filter((id) => prNamesCell(prView, id)) : [], prKnown: true };
      },
      post: (m) => { w.mails.push(m); return w.mails.length; },
      wake: (seat, id) => { w.wakes.push(`${seat}#${id}`); return 'wake ok'; },
      fact: (row) => { w.facts.push({ ts: new Date(nowMs).toISOString(), ...row }); },
      evidence: (v, cell, line, by) => appendEvidenceLine(v, cell, line, by),
    },
  };
  return w;
}

const lane = (host: string, green: boolean): string => `/hq/seat-state/RES/evidence/PREGATE-${green ? 'GREEN' : 'RED'}/${PR}-${HEAD.slice(0, 12)}-${host}`;
const evidenceOf = (): string => listChecklist(V).items.find((c) => c.id === CELL)?.evidence ?? '';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prev = getElanousConfigDirOverride();
  const rows: unknown[] = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = ctx.seed + k;
      const host = ['gate-a', 'gate-b'][seed % 2]!;
      const byTitle = seed % 3 === 0;
      const nowMs = Date.parse('2026-12-01T06:40:00.000Z') + seed * 60_000;
      const base = { seat: HAND, pr: PR, head: HEAD, host };
      const at = (c: string): World => world(join(ctx.universeRoot, `s${seed}-${ctx.engine}-${c}`), ctx.engine, byTitle, nowMs);

      // R1 + R2
      const a = at('pass');
      const e = await pregateEnd({ ...base, status: 'LIGHT_PASS_NOT_FULL_GATE', receipt: lane(host, true) }, a.ports);
      const doneBody = `[손 완료] ${HAND} · ${CELL} · PR #${PR} · pregate PASS(${host}) · 영수 ${lane(host, true)} · 다음: 착지 대기`;
      if (!e.acted || !e.pass || e.cell !== CELL || a.mails.length !== 1 || a.mails[0]!.body !== doneBody || a.mails[0]!.kind !== 'report' || a.mails[0]!.to !== HAND || a.mails[0]!.from !== 'DSP')
        return fail('R1 PASS report mail', JSON.stringify({ e, mails: a.mails }));
      if (a.mails[0]!.refs.join(' ') !== `cell:${CELL} pr:${PR} pregate:end`) return fail('R1 refs', a.mails[0]!.refs.join(' '));
      if (a.wakes.join(',') !== `${HAND}#1`) return fail('R1 wake', a.wakes.join(','));
      const done = a.facts.filter((f) => f.type === 'hand' && f.state === 'done');
      if (done.length !== 1 || done[0]!.seat !== HAND || done[0]!.cell !== CELL || done[0]!.ref !== `pr:${PR}` || done[0]!.to !== HEAD.slice(0, 12) || done[0]!.receipt !== lane(host, true) || done[0]!.from !== host)
        return fail('R1 hand/done fact', JSON.stringify(a.facts));
      if (!evidenceOf().split('\n').includes(`pr:${PR}`)) return fail('R1 pr evidence line', evidenceOf());
      if (listChecklist(V).items.find(c => c.id === 'OTHER-CELL')?.evidence) return fail('R1 unrelated cell evidence', 'OTHER-CELL was changed');
      const ho = handDoneHandoffs(a.facts);
      if (ho.length !== 1 || ho[0]!.seat !== HAND || ho[0]!.ref !== `#${PR}` || ho[0]!.cells.join() !== CELL || ho[0]!.atMs !== nowMs) return fail('R1 KPI hand-off', JSON.stringify(ho));
      await pregateEnd({ ...base, status: 'GATES_PASS_REVIEW_REQUIRED', receipt: lane(host, true) }, a.ports);
      if (evidenceOf().split('\n').filter((l) => l === `pr:${PR}`).length !== 1 || (a.mails.length as number) !== 2) return fail('R2 second PASS', evidenceOf());

      // R3 — RED wakes the hand with the failed step
      const c = at('red');
      const e3 = await pregateEnd({ ...base, status: 'RED', receipt: lane(host, false), fail: 'changed-tsc' }, c.ports);
      const redBody = `[손 pregate RED] ${HAND} · ${CELL} · PR #${PR} · pregate RED(${host}) · 실패 changed-tsc · 영수 ${lane(host, false)} · 다음: 고쳐서 push → pregate --light`;
      if (e3.pass !== false || c.mails.length !== 1 || c.mails[0]!.body !== redBody || c.wakes.length !== 1) return fail('R3 RED mail', JSON.stringify(c.mails));
      if (c.facts.length || evidenceOf().includes(`pr:${PR}`)) return fail('R3 RED must not write hand/done or evidence', JSON.stringify(c.facts));

      // R4 — a seat without a cell for this PR: nothing
      const d = at('judge');
      const j = await pregateEnd({ ...base, seat: 'JUD-B', status: 'LIGHT_PASS_NOT_FULL_GATE', receipt: lane(host, true) }, d.ports);
      if (j.acted || d.mails.length || d.facts.length || d.wakes.length) return fail('R4 not a hand PR', JSON.stringify({ j, mails: d.mails }));
      // R5 — a judge holding exactly ONE cell pregates someone else's known PR: still nothing (no fallback to its one cell)
      const g = at('judge-one');
      const jg = await pregateEnd({ ...base, pr: PR + 1, status: 'LIGHT_PASS_NOT_FULL_GATE', receipt: lane(host, true) }, { ...g.ports,
        cellFacts: () => ({ version: V, ownPrCells: [], held: [CELL], namedByPr: [], prKnown: true }) });
      if (jg.acted || g.mails.length || g.facts.length || evidenceOf().includes(`pr:${PR + 1}`)) return fail('R5 one-cell judge on a known foreign PR', JSON.stringify({ jg, mails: g.mails }));
      rows.push({ seed, host, byTitle });
    }
  } finally {
    resetElanousConfigDir(); if (prev) setElanousConfigDir(prev, 'programmatic');
  }
  ctx.recorder.event('hand-done-report', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-HAND-DONE-REPORT',
  title: 'the pregate end mails the calling hand one fixed line and wakes it (PASS: [손 완료] ⊕ hand/done fact ⊕ pr:<N> evidence on its cell · RED: the failed step) · a seat without a cell for the PR gets nothing',
  run,
}];
