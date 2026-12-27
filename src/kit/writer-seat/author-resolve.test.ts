// AUTHOR-RESOLVE — the writer chain (kit/writer-seat) and the synthetic events that drove it: a land refusal on a hand branch
// reaches that hand's real mailbox, a judge refusal reaches the cell's writer, and the question ledger shows the seat (not
// AUTHOR) with the path. Expectations are independent literals (rule 11) — seat names are written out, never read from a
// product constant.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWriterRules, resolveWriterSeat, seatOf } from './index.js';
import { liveWriterRules } from './live.js';
import { loadIncidentPolicy } from '../../land-graph/lane-order.js';
import { caseId, reconcileIncidents, resolveOwner, coordinatorOf, type Refusal } from '../../land-graph/refusal-incident.js';
import { readCases } from '../case-ledger/index.js';
import { MsgStore } from '../../msg/msg-store.js';
import { resolveJudgeRefusalOwner } from './index.js';
import { runTick, type ButlerPorts } from '../../judge-butler/body.js';
import { fileMemory } from '../../judge-butler/memory.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import { classifyBoardRequirements } from '../requirement-judge/index.js';
import { judgeRows, landRows, type SubjectRules } from '../qa-ledger/ledger.js';

const dirs: string[] = [];
const tmp = (tag: string): string => { const d = mkdtempSync(join(tmpdir(), `author-resolve-${tag}-`)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const RULES = parseWriterRules({
  writer_line: '^\\s*작성\\s*[:：]\\s*([A-Za-z][A-Za-z0-9-]*)',
  branch_owners: [{ match: '^hand-?(agy|cc)-(\\d+)/', seat: 'HAND-$1-$2' }, { match: '^hand-?(\\d+)(?:-[^/]*)?/', seat: 'HAND-$1' }, { match: '(', seat: 'BAD' }],
  owner_fallback: 'dsp',
});

describe('kit/writer-seat — one chain', () => {
  test('PR body → branch → cell writer → cell owner → fallback · each pick says its path', () => {
    const p = (pr: { body?: string; headRef?: string } | null, cell: { writer?: string | null; owner?: string | null } | null) => {
      const w = resolveWriterSeat({ pr, cell }, RULES); return [w.seat, w.basis, w.path];
    };
    expect(p({ body: '칸: X\n작성: hand-14\n', headRef: 'hand-agy-3/a' }, null)).toEqual(['HAND-14', 'pr-body', 'pr-body HAND-14 ✓']);
    expect(p({ headRef: 'hand-agy-3/a' }, { owner: 'OP' })).toEqual(['HAND-AGY-3', 'branch', 'pr-body ✗ · branch hand-agy-3/a → HAND-AGY-3 ✓']);
    expect(p({ headRef: 'hand03/b' }, null)).toEqual(['HAND-03', 'branch', 'pr-body ✗ · branch hand03/b → HAND-03 ✓']);
    expect(p({ headRef: 'fix/c' }, { writer: 'HAND-27', owner: 'OP' })).toEqual(['HAND-27', 'cell-writer', 'pr-body ✗ · branch fix/c ✗ · cell-writer HAND-27 ✓']);
    expect(p(null, { writer: null, owner: 'TC/claude' })).toEqual(['TC', 'cell-owner', 'cell-writer ✗ · cell-owner TC ✓']);
    expect(p(null, { owner: '-' })).toEqual(['DSP', 'fallback', 'cell-writer ✗ · cell-owner ✗ · fallback DSP ✓']);
    expect(p(null, null)).toEqual(['DSP', 'fallback', 'fallback DSP ✓']);
  });
  test('a bad branch regex is skipped · empty / junk seat fields name nobody', () => {
    expect(RULES.branchRules.length).toBe(2);
    expect([seatOf('OP/claude'), seatOf('-'), seatOf('none'), seatOf(''), seatOf(null), seatOf('hand-02')]).toEqual(['OP', null, null, null, null, 'HAND-02']);
  });
  test('the shipped pack: fallback DSP · the pool-hand branches name their hand', () => {
    const live = liveWriterRules();
    expect(live.fallback).toBe('DSP');
    expect(['hand-agy-1/x', 'hand-cc-2/y', 'hand15/z', 'hand-05/w'].map(b => resolveWriterSeat({ pr: { headRef: b } }, live).seat))
      .toEqual(['HAND-AGY-1', 'HAND-CC-2', 'HAND-15', 'HAND-05']);
  });
});

describe('judge refusal owner — PR author first, never bypass to L0', () => {
  const facts = (pr: number, body: string | null, headRef: string | null): PrFacts => ({
    pr, merged: true, landedHead: 'a'.repeat(40), files: [], securityFindings: [], receipt: null, binding: null, body, headRef,
  });
  test('newest cited PR author wins before cell owner', () => {
    const cell = { id: 'CR-9', status: 'yellow', evidence: '#40493\n#40494', owner: 'OP', writerSeat: null };
    const refs = new Map([[40493, facts(40493, '작성: HAND-03', 'hand-03/old')], [40494, facts(40494, null, 'hand-agy-2/fix')]]);
    expect(resolveJudgeRefusalOwner(cell, refs, RULES, 'OP')).toEqual({
      seat: 'HAND-AGY-2', basis: 'branch', path: 'pr-body ✗ · branch hand-agy-2/fix → HAND-AGY-2 ✓',
    });
  });
  test('L0 in PR body and cell owner is skipped in favor of cell writer', () => {
    const cell = { id: 'CR-10', status: 'yellow', evidence: '#40495', owner: 'OP/claude', writerSeat: 'HAND-27' };
    const refs = new Map([[40495, facts(40495, '작성: OP', 'op/qa')]]);
    expect(resolveJudgeRefusalOwner(cell, refs, RULES, 'OP')).toEqual({
      seat: 'HAND-27', basis: 'cell-writer', path: 'pr#40495:OP(L0-skip) · cell-writer HAND-27 ✓',
    });
  });
});

const WIN_START = Date.parse('2026-11-30T23:00:00Z');
describe('synthetic land refusal → the hand\'s own mailbox', () => {
  test('merge-conflict on hand-agy-3/… opens ONE case owned by HAND-AGY-3 and the request mail lands in its box (not AUTHOR · not TC)', () => {
    const stateRoot = tmp('land');
    const store = new MsgStore(join(stateRoot, 'msg', 'messages.db'));
    try {
      const p = loadIncidentPolicy()!;
      const pr = { number: 41114, head: 'f'.repeat(40), title: 'feat: synthetic', headRef: 'hand-agy-3/synthetic', body: '칸: SYN-1' };
      const owner = resolveOwner(pr, p, { writer: null, owner: 'TC' });
      const r: Refusal = { pr: pr.number, head: pr.head, cls: 'needs-finisher', title: pr.title, fix: 'merge origin/main, resolve, push', owner, coordinator: coordinatorOf(owner.seat, p) };
      const now = new Date('2026-12-01T00:00:00Z');
      const t = reconcileIncidents({ stateRoot, policy: p, now, refusals: [r], openPrs: new Map([[pr.number, pr.head]]), stillBlocked: new Set([pr.number]),
        post: (to, body, o) => { store.post({ from: 'LAND-GRAPH', to, kind: 'request', intent: 'request', body, refs: [`incident:${o.correlationId}`] }, { dedupe: false }); } });
      expect(t.opened).toEqual(['pr-41114-needs-finisher']);
      const box = store.list('HAND-AGY-3', 0, 10);
      expect(box.length).toBe(1);
      expect(box[0]!.body).toContain('#41114');
      expect(store.list('TC', 0, 10).length).toBe(0);
      expect(store.list('AUTHOR', 0, 10).length).toBe(0);
      const kase = readCases(stateRoot, 'land-refusal').find(c => c.id === caseId(41114, 'needs-finisher'))!;
      expect(kase.owner).toBe('HAND-AGY-3');
      // the question ledger reads the case: the refusal row is addressed to the hand, with the case and the path
      const rows = landRows([{ at: '2026-11-30T23:59:00.000Z', pr: 41114, event: 'refused', cls: 'needs-finisher', why: 'x' }],
        { sinceMs: WIN_START, untilMs: WIN_START + 2 * 3_600_000, refusedEvents: ['refused'], answerEvents: ['landed'],
          cases: new Map([[kase.id, { owner: kase.owner, why: kase.history[0]!.why, detectedAt: kase.detectedAt }]]) }, R);
      expect(rows.map(x => [x.to, x.toPath?.startsWith('case pr-41114-needs-finisher · owner by branch (pr-body ✗ · branch hand-agy-3/synthetic → HAND-AGY-3 ✓)')])).toEqual([['HAND-AGY-3', true]]);
    } finally { store.close(); }
  });
});

const R: SubjectRules = { cos: ['COS'], docPrefixes: ['DOC'], machines: new Set(['JUDGE-BUTLER', 'LAND-GRAPH']) };
const T = Date.parse('2026-12-01T00:00:00Z');
const at = (m: number) => new Date(T + m * 60_000).toISOString();

describe('question ledger — who each refusal asks', () => {
  test('land: finisher-owned conflict → LAND-GRAPH · graph retry class → LAND-GRAPH · case → its owner (answered when the owner pushed) · nothing → AUTHOR', () => {
    const rows = landRows([
      { at: at(1), pr: 1, event: 'refused', cls: 'merge-conflict', autoMerge: true },
      { at: at(2), pr: 2, event: 'refused', cls: 'gh-error' },
      { at: at(3), pr: 3, event: 'refused', cls: 'tsc' },
      { at: at(4), pr: 4, event: 'refused', cls: 'pregate-red' },
    ], { sinceMs: T, untilMs: T + 3_600_000, refusedEvents: ['refused'], answerEvents: ['landed'], selfClasses: ['gh-error'],
      cases: new Map([['pr-3-tsc', { owner: 'HAND-06', why: 'owner by branch (pr-body ✗ · branch hand-06/a → HAND-06 ✓)', detectedAt: at(3), resolved: { at: at(30), why: 'owner-acted: head → abc' } }]]) }, R);
    expect(rows.map(r => [r.pr, r.to, r.toPath, r.answer ? `${r.answer.by}/${r.answer.subject}/${r.answer.how}` : null, r.unanswered])).toEqual([
      [1, 'LAND-GRAPH', 'finisher (smart refresh · the graph merges main itself)', null, true],
      [2, 'LAND-GRAPH', 'graph retry (incident.skip gh-error)', null, true],
      [3, 'HAND-06', 'case pr-3-tsc · owner by branch (pr-body ✗ · branch hand-06/a → HAND-06 ✓)', 'HAND-06/seat/case:owner-acted', false],
      [4, 'AUTHOR', 'no refusal case recorded', null, true],
    ]);
  });
  test('judge: the recipient the butler recorded · a legacy row says so', () => {
    const rows = judgeRows([
      { at: at(1), kind: 'sign-refused', subject: 'A-1', why: 'sim', extra: { to: 'HAND-AGY-1', toBasis: 'cell-writer', toPath: 'cell-writer HAND-AGY-1 ✓' } },
      { at: at(2), kind: 'not-signed', subject: 'B-2', why: 'missing' },
    ], { sinceMs: T, untilMs: T + 3_600_000, refusedKinds: ['sign-refused', 'not-signed'], signKinds: ['sign'] }, R);
    expect(rows.map(r => [r.cell, r.to, r.toPath])).toEqual([['A-1', 'HAND-AGY-1', 'cell-writer: cell-writer HAND-AGY-1 ✓'], ['B-2', 'AUTHOR', 'legacy row (no recipient recorded)']]);
  });
});

describe('synthetic judge refusal → the cell\'s writer (not the coordinator owner)', () => {
  test('must-unmet on a coordinator-held cell goes to its writer · the case row records who and why', async () => {
    const H = 'a'.repeat(40);
    const memory = fileMemory(tmp('judge'));
    const writer = ['HAND', '27'].join('-');
    const c = { id: 'CR-9', status: 'yellow', title: 'criterion', owner: 'OP', writerSeat: writer, evidence: '#40494', doneCriterion: '[must] core works', updatedAt: '2026-12-01T00:00:00Z' };
    const pf = new Map([[40494, { pr: 40494, merged: true, landedHead: H, files: ['src/release-loop/checklist-cr9.ts'], securityFindings: [],
      receipt: { head: H, dir: `PREGATE-GREEN/40494-${H.slice(0, 12)}-host-a`, focusedFiles: 1, focused: { pass: 3, fail: 0 }, focusedExit: 0 },
      binding: { declared: ['CR-9'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } satisfies PrFacts]]);
    const mail: Array<[string, string]> = [];
    const ports: ButlerPorts = { memory, merged: new Set([40494]), freshFacts: () => pf, readCell: id => (id === 'CR-9' ? c : null), sign: () => { throw new Error('must not sign'); },
      decomposeCriterion: async () => ({ trusted: true, policyVersion: '1', requirements: [{ id: 'R1', text: 'core works', classification: 'must' }] }),
      judgeCriterion: input => classifyBoardRequirements(input, { callLLM: async () => JSON.stringify({ requirements: input.requirements.map(r => ({ id: r.id, classification: r.classification, fulfilled: false,
        evidenceIds: [input.evidence[0]!.id], reason: 'PR files never touch the core path', gap: 'contradicted', clause: 'core works' })) }) }),
      expireHolds: () => [], post: (_k, to, body) => { mail.push([to, body]); return 1; }, answerHand: () => null, escalateHand: () => null,
      writerRules: RULES };
    const r = await runTick({ now: new Date('2026-12-01T00:10:00Z'), version: '0.4.2', cells: [c], prFacts: pf, holds: [], blocks: [], hands: [] }, ports);
    expect(r.signed).toEqual([]);
    const returned = mail.filter(([, b]) => b.startsWith('[판정 집사 · 필수 반송] CR-9'));
    expect(returned.map(([to]) => to)).toEqual(['HAND-27']);
    const refused = memory.cases().filter(k => k.kind === 'sign-refused' && k.subject === 'CR-9');
    expect(refused.map(k => k.extra)).toEqual([{ to: 'HAND-27', toBasis: 'cell-writer', toPath: 'cell-writer HAND-27 ✓', rowAnswers: {}, tier: 'signature-only' }]);
  });
});
