import { lintStage } from './index.js';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, addItems, listChecklist, setItem } from '../../release-loop/checklist.js';
import { ledgerRecurrenceProof, lintPrinciples, loadPrinciplesPolicy, parsePrinciplesPolicy, principlesPolicyPath, type PrinciplesPolicy } from './index.js';
import { liveWaitCellCount, mailDoorOwnerAnswer, PrinciplesRefusedError } from './live.js';

const NOW = new Date('2026-11-30T06:00:00Z');
const POLICY_YAML = `
schema: 1
baseline:
  live-wait-done:
    check: live-wait-done
    stages: { goal: warn, claim: warn, cell-door: refuse }
    live_kinds: [postpub]
    live_dispatch_kinds: [measure]
    live_universes: [live]
    synthetic_universes: [test, ops-synthetic, sim]
    goal_live_tags: [live]
    goal_synthetic_tags: [e4]
    fix: FIX-LIVE
  no-edge-fu:
    check: auto-paper-cell
    stages: { cell-door: refuse }
    paper_purposes: [edge-fu, e4-paper]
    fix: FIX-FU
  owner-valid:
    check: owner-valid
    stages: { cell-door: refuse, claim: warn }
    fix: FIX-OWNER
  done-proof-required:
    check: done-proof-required
    stages: { cell-add: refuse, cell-set: refuse }
    fix: FIX-PROOF
  core-edge:
    enforced_by: elsewhere
exceptions:
  - { rule: done-proof-required, subject: "*", stage: cell-set, effect: warn, reason: "기존 칸 이관", expires: 2026-12-07 }
  - { rule: done-proof-required, subject: old-gen, stage: cell-add, effect: warn, reason: "생성기 이관", expires: 2026-11-15 }
  - { rule: live-wait-done, subject: LIVE-OK, reason: "돈 — VM", expires: 2026-12-13 }
  - { rule: live-wait-done, subject: LIVE-OLD, reason: "old", expires: 2026-11-01 }
  - { rule: no-edge-fu, subject: crown-gen, reason: "CEO 11-30 지시", expires: 2026-12-13 }
`;
const policy: PrinciplesPolicy = parsePrinciplesPolicy(parse(POLICY_YAML));
const dead = (seat: string) => (seat === 'RES' ? { guide: 'GUIDE-RES' } : seat === 'MACROPHAGE' ? { guide: 'g', forward: 'GUARDIAN' } : null);
const ctx = { now: NOW, ownerAnswer: dead };

test('policy: the baseline bundle parses with stage columns; an enforced-elsewhere rule has no check; bad exception rows are problems', () => {
  expect(policy.rules.map((r) => [r.name, r.check ?? null])).toEqual([['live-wait-done', 'live-wait-done'], ['no-edge-fu', 'auto-paper-cell'], ['owner-valid', 'owner-valid'], ['done-proof-required', 'done-proof-required'], ['core-edge', null]]);
  expect(policy.rules[0]!.stages).toEqual({ goal: 'warn', claim: 'warn', 'cell-door': 'refuse' });
  expect(policy.exceptions).toHaveLength(5);
  const bad = parsePrinciplesPolicy(parse('baseline: {}\nexceptions:\n  - { rule: x, subject: y, reason: "", expires: soon }\n'));
  expect(bad.exceptions).toEqual([]);
  expect(bad.problems).toEqual(['baseline must be a non-empty map', 'exceptions[0]: needs rule · subject · reason · expires YYYY-MM-DD']);
});

test('the repo policy file loads clean and names the implemented checks', () => {
  const real = loadPrinciplesPolicy(principlesPolicyPath());
  expect(real.problems).toEqual([]);
  expect(real.rules.filter((r) => r.check).map((r) => r.name).sort()).toEqual(['core-edge-proof', 'done-proof-required', 'live-wait-done', 'machine-cell-says-its-fault', 'no-edge-fu', 'owner-valid']);
});

test('live-wait-done: kind/dispatchKind/universe decide the class — the criterion text is never read', () => {
  const at = (cell: object) => lintPrinciples('cell-door', { subject: 'cell', id: 'C', ...cell }, policy, ctx).map((f) => [f.rule, f.level]);
  expect(at({ kind: 'postpub' })).toEqual([['live-wait-done', 'refuse']]);
  expect(at({ dispatchKind: 'measure' })).toEqual([['live-wait-done', 'refuse']]);
  expect(at({ doneProof: { universe: 'live', command: '' } })).toEqual([['live-wait-done', 'refuse']]);
  expect(at({ kind: 'postpub', doneProof: { universe: 'ops-synthetic', command: 'bun test x.test.ts' } })).toEqual([]);
  expect(at({ doneProof: { universe: 'sim', command: '   ' } })).toEqual([['live-wait-done', 'refuse']]);
  expect(at({ doneProof: { universe: 'moon', command: 'x' } })).toEqual([['live-wait-done', 'refuse']]);
  expect(at({ dispatchKind: 'code' })).toEqual([]);
  // the same subject at the claim stage is a warn, at round (no column) nothing
  expect(lintPrinciples('claim', { subject: 'cell', id: 'C', kind: 'postpub' }, policy, ctx).map((f) => f.level)).toEqual(['warn']);
  expect(lintPrinciples('round', { subject: 'cell', id: 'C', kind: 'postpub' }, policy, ctx)).toEqual([]);
});

test('done-proof-required: a declared writer\'s new cell without doneProof is refused; with one it passes; an undeclared store call is not judged', () => {
  const add = (cell: object) => lintPrinciples('cell-add', { subject: 'cell', id: 'N', ...cell }, policy, ctx).map((f) => [f.rule, f.level]);
  expect(add({ origin: { by: 'hand', via: 'cli' } })).toEqual([['done-proof-required', 'refuse']]);
  expect(add({ origin: { by: 'generator', generator: 'land-graph', purpose: 'work' } })).toEqual([['done-proof-required', 'refuse']]);
  expect(add({ origin: { by: 'hand', via: 'cli' }, doneProof: { universe: 'test', command: 'bun test n.test.ts' } })).toEqual([]);
  expect(add({})).toEqual([]);
  // the cell-door stage (every write) does not carry this rule — add and set do
  expect(lintPrinciples('cell-door', { subject: 'cell', id: 'N', origin: { by: 'hand' } }, policy, ctx)).toEqual([]);
});

test('time-boxed exception (effect warn · stage · *): an existing cell set warns until the date; an expired writer row refuses', () => {
  const [set] = lintPrinciples('cell-set', { subject: 'cell', id: 'OLD-CELL', origin: { by: 'hand', via: 'cli' } }, policy, ctx);
  expect([set!.level, set!.message]).toEqual(['warn', '완료 증명(doneProof{universe, command})이 없다 — 새 칸은 완료를 재는 우주와 명령 한 줄을 갖는다 · 한시 경고 ~2026-12-07 (기존 칸 이관)']);
  // the * row is scoped to cell-set: a new cell is still refused
  expect(lintPrinciples('cell-add', { subject: 'cell', id: 'NEW', origin: { by: 'hand', via: 'cli' } }, policy, ctx).map((f) => f.level)).toEqual(['refuse']);
  // after the date the same set refuses
  expect(lintPrinciples('cell-set', { subject: 'cell', id: 'OLD-CELL', origin: { by: 'hand' } }, policy, { ...ctx, now: new Date('2026-12-08T00:00:00Z') }).map((f) => f.level)).toEqual(['refuse']);
  // a writer row past its date refuses and names it
  const [gen] = lintPrinciples('cell-add', { subject: 'cell', id: 'G', origin: { by: 'generator', generator: 'old-gen', purpose: 'work' } }, policy, ctx);
  expect([gen!.level, gen!.message.includes('예외 만료 2026-11-15 (생성기 이관)')]).toEqual(['refuse', true]);
});

test('exceptions: an unexpired row silences; an expired row refuses and names its expiry', () => {
  expect(lintPrinciples('cell-door', { subject: 'cell', id: 'LIVE-OK', kind: 'postpub' }, policy, ctx)).toEqual([]);
  const [f] = lintPrinciples('cell-door', { subject: 'cell', id: 'LIVE-OLD', kind: 'postpub' }, policy, ctx);
  expect(f!.level).toBe('refuse');
  expect(f!.message).toContain('예외 만료 2026-11-01 (old)');
  // an expired row turns even a warn stage into a refusal
  expect(lintPrinciples('claim', { subject: 'cell', id: 'LIVE-OLD', kind: 'postpub' }, policy, ctx).map((x) => x.level)).toEqual(['refuse']);
});

test('no-edge-fu: a generator edge-fu / e4-paper cell is refused; work cells and hands pass; a named generator exception passes', () => {
  const gen = (generator: string, purpose: 'work' | 'edge-fu' | 'e4-paper') => lintPrinciples('cell-door', { subject: 'cell', id: 'X-FU', origin: { by: 'generator', generator, purpose } }, policy, ctx).map((f) => f.rule);
  expect(gen('dev-review', 'edge-fu')).toEqual(['no-edge-fu']);
  expect(gen('judge-butler', 'e4-paper')).toEqual(['no-edge-fu']);
  expect(gen('land-graph', 'work')).toEqual([]);
  expect(gen('crown-gen', 'edge-fu')).toEqual([]);
  expect(lintPrinciples('cell-door', { subject: 'cell', id: 'X-FU', origin: { by: 'hand' } }, policy, ctx)).toEqual([]);
});

test('owner-valid: a dead address or an old forward address refuses; a live seat and a sub-seat of it pass', () => {
  const own = (owner: string) => lintPrinciples('cell-door', { subject: 'cell', id: 'O', owner }, policy, ctx).map((f) => f.message);
  expect(own('RES')).toEqual(['주인 RES 는 답하는 자리가 없다 — GUIDE-RES']);
  expect(own('RES/infra')).toEqual(['주인 RES 는 답하는 자리가 없다 — GUIDE-RES']);
  expect(own('MACROPHAGE')).toEqual(['주인 MACROPHAGE 는 옛 주소다 → GUARDIAN']);
  expect(own('TC-1')).toEqual([]);
});

test('owner-valid reads the real mail-door book: RES and REL answer none, TC answers', () => {
  expect(mailDoorOwnerAnswer('RES')).not.toBeNull();
  expect(mailDoorOwnerAnswer('REL')).not.toBeNull();
  expect(mailDoorOwnerAnswer('TC')).toBeNull();
});

test('goal stage: live-only REQUIRED EVIDENCE tags warn; a synthetic tag beside them passes', () => {
  expect(lintPrinciples('goal', { subject: 'goal', id: 'G', evidenceTags: ['requested', 'live'] }, policy, ctx).map((f) => [f.rule, f.level])).toEqual([['live-wait-done', 'warn']]);
  expect(lintPrinciples('goal', { subject: 'goal', id: 'G', evidenceTags: ['live', 'E4'] }, policy, ctx)).toEqual([]);
  expect(lintPrinciples('goal', { subject: 'goal', id: 'G', evidenceTags: ['requested', 'wiring'] }, policy, ctx)).toEqual([]);
});

test('KPI live_wait_cells counts open live-wait cells without proof or exception', () => {
  const cells = [
    { id: 'A', status: 'yellow', kind: 'postpub' },
    { id: 'B', status: 'done', kind: 'postpub' },
    { id: 'C', status: 'red', dispatchKind: 'measure', doneProof: { universe: 'test', command: 'bun test c.test.ts' } },
    { id: 'LIVE-OK', status: 'yellow', kind: 'postpub' },
    { id: 'D', status: 'yellow', dispatchKind: 'code' },
  ];
  expect(liveWaitCellCount(cells, policy, NOW)).toBe(1);
});

// ── the cell door on the real store (test universe) ──────────────────────────────────────────────────────────────────
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'principles-door-')); setElanousConfigDir(dir); });
afterEach(() => { resetElanousConfigDir(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });

const refusal = (fn: () => unknown): string => { try { fn(); return 'passed'; } catch (e) { return e instanceof PrinciplesRefusedError ? `refused ${e.findings.map((f) => f.rule).join(',')}` : `error ${String(e)}`; } };

test('cell door: a hand\'s new cell without doneProof is refused at add; a done-when set on an existing cell without proof only warns', () => {
  expect(refusal(() => addItem('9.9.9', { id: 'PL-NP', title: 'no proof', dispatchKind: 'ops', origin: { by: 'hand', via: 'cli' } }))).toBe('refused done-proof-required');
  // CELL-DOOR-NO-KIND-MEANS-CODE: no dispatchKind = a code cell — its missing contract is refused at add too, in the same refusal
  expect(refusal(() => addItem('9.9.9', { id: 'PL-NK', title: 'no kind', origin: { by: 'hand', via: 'cli' } }))).toBe('refused core-edge-proof,done-proof-required');
  addItem('9.9.9', { id: 'PL-OLD', title: 'written before the door' });
  const warned: string[] = [];
  const err = console.error; console.error = (...a: unknown[]) => { warned.push(a.map(String).join(' ')); };
  // the shipped «기존 칸 doneProof 이관» row: warn while it is open, refuse after its date (the test reads the row, no date literal)
  const row = loadPrinciplesPolicy().exceptions.find((e) => e.rule === 'done-proof-required' && e.subject === '*' && e.stage === 'cell-set');
  expect(row?.effect).toBe('warn');
  const open = row!.expires >= new Date().toISOString().slice(0, 10);
  let outcome = '';
  try { outcome = refusal(() => setItem('9.9.9', 'PL-OLD', { doneCriterion: 'focused exit 0', origin: { by: 'hand', via: 'cli' } }, 'OP')); } finally { console.error = err; }
  expect(outcome).toBe(open ? 'passed' : 'refused done-proof-required');
  if (open) expect(warned.filter((l) => l.includes('principles-lint done-proof-required @cell-set · PL-OLD'))).toHaveLength(1);
});

test('cell door: add with a live-wait class and no E4 is refused; with a synthetic E4 it is stored with its proof', () => {
  expect(refusal(() => addItem('9.9.9', { id: 'PL-LIVE', title: 'measure after publish', dispatchKind: 'measure' }))).toBe('refused live-wait-done');
  expect(listChecklist('9.9.9').items.map((i) => i.id)).toEqual([]);
  addItem('9.9.9', { id: 'PL-E4', title: 'measure in the test universe', dispatchKind: 'measure', doneProof: { universe: 'test', command: 'bun test src/x.test.ts' } });
  expect(listChecklist('9.9.9').items.find((i) => i.id === 'PL-E4')?.doneProof).toEqual({ universe: 'test', command: 'bun test src/x.test.ts' });
});

test('cell door: a done-when change on set passes the door (clearing the proof of a live-wait cell is refused)', () => {
  addItem('9.9.9', { id: 'PL-SET', title: 't', kind: 'postpub', doneProof: { universe: 'ops-synthetic', command: 'eln sim run x' } });
  expect(refusal(() => setItem('9.9.9', 'PL-SET', { doneProof: null }, 'OP'))).toBe('refused live-wait-done');
  expect(refusal(() => setItem('9.9.9', 'PL-SET', { doneCriterion: 'focused exit 0' }, 'OP'))).toBe('passed');
  addItem('9.9.9', { id: 'PL-CODE', title: 'c' });
  expect(refusal(() => setItem('9.9.9', 'PL-CODE', { dispatchKind: 'measure' }, 'OP'))).toBe('refused live-wait-done');
  expect(refusal(() => setItem('9.9.9', 'PL-CODE', { evidence: 'one line' }, 'OP'))).toBe('passed');
});

test('cell door: a generator edge FU is refused (bulk too — nothing written) and the fix line names the exception file', () => {
  let message = '';
  try { addItem('9.9.9', { id: 'PL-FU', title: 'edge', origin: { by: 'generator', generator: 'dev-review', purpose: 'edge-fu' } }); } catch (e) { message = String(e); }
  expect(message).toContain('principles-lint no-edge-fu @cell-door · PL-FU');
  expect(message).toContain('graphs/policies/principles-lint.yaml');
  const bulk = addItems('9.9.9', [{ id: 'PL-B1', title: 'ok' }, { id: 'PL-B2', title: 'paper', origin: { by: 'generator', generator: 'judge-butler', purpose: 'e4-paper' } }]);
  expect(bulk.errors.map((e) => e.row)).toEqual([2]);
  expect(listChecklist('9.9.9').items.map((i) => i.id)).toEqual([]);
});

test('ledgerRecurrenceProof: a recurring-class cell closes on the agent\'s own ledger (ops-synthetic · 24 h · shell-quoted class)', () => {
  expect(ledgerRecurrenceProof('autopsy', 'run:natural-language-research:question-plan:aborted')).toEqual({
    universe: 'ops-synthetic', command: "eln loop agent autopsy memory --grep 'run:natural-language-research:question-plan:aborted' --since 24h" });
  expect(ledgerRecurrenceProof('autopsy', "land:it's").command).toBe("eln loop agent autopsy memory --grep 'land:it'\\''s' --since 24h");
});

test('launch surfaces unreadable policy evidence', () => {
  const result = lintStage('launch', { subject: 'goal', id: 'fixture', evidenceTags: [] }, loadPrinciplesPolicy('/no-such-principles-policy.yaml'));
  expect(result.lines[0]).toContain('principles-lint policy-unreadable @launch');
});
