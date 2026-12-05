// RUN-DOCTOR-BLOCKS-SELF-HEAL — scene over the shipped policy (graphs/policies/block-heal.yaml): the 12-05 morning's open blocks
// (ENOSPC on GUARDIAN · judge waits on JUDGE-BUTLER · an author handover · a wait on a seat nobody answers · a money question)
// each get their healer once, a silent healer climbs one step and then to COS, decision blocks ride ONE card. Literal expectations.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { BLOCK_HEAL_POLICY_PATH, loadBlockHealPolicy, parseBlockHealPolicy, planBlockHeal, runBlockHeal, type HealBlock, type HealPorts, type HealRow } from './index.js';

const policy = loadBlockHealPolicy();
const T = (hhmm: string): Date => new Date(`2026-12-05T${hhmm}:00.000Z`);
const ladder: Record<string, string> = { 'HAND-09': 'TC', 'HAND-03': 'TC', TC: 'OP', 'JUDGE-BUTLER': 'OP', GUARDIAN: 'OP', OP: 'CEO', COS: 'OP', MK: 'OP', UX: 'OP' };
const ports: HealPorts = {
  parentOf: (s) => ladder[s] ?? 'OP',
  missingOwner: (s) => (s === 'RES' ? { to: 'GUARDIAN', why: 'nobody answers RES (address book) — resources are GUARDIAN now' } : null),
};
const disk: HealBlock = { version: '0.4.6', cell: 'MINIH-DISK-ENOSPC', by: 'HAND-09', on: 'GUARDIAN', at: '2026-12-05T07:00:00.000Z', kind: 'question', about: 'other', reason: 'git worktree add: No space left on device' };
const judge: HealBlock = { version: '0.4.6', cell: 'X-RECEIPT', by: 'HAND-03', on: 'JUDGE-BUTLER', at: '2026-12-05T07:05:00.000Z', kind: 'receipt', reason: 'PR #42700 merged, waiting for the verdict' };
const author: HealBlock = { version: '0.4.6', cell: 'Y-HANDOVER', by: 'HAND-03', on: 'TC', at: '2026-12-05T07:10:00.000Z', kind: 'question', about: 'writer', reason: '작성자 인계 필요', decisionOwner: 'UX' };
const missing: HealBlock = { version: '0.4.6', cell: 'Z-RES', by: 'HAND-09', on: 'RES', at: '2026-12-05T07:15:00.000Z', kind: 'question', reason: 'RES 의 영수 회신' };
const money: HealBlock = { version: '0.4.6', cell: 'GPU-POD', by: 'MK', on: 'OP', at: '2026-12-05T07:20:00.000Z', kind: 'approval', about: 'money', reason: 'RunPod pod 예산 승인' };
const secret: HealBlock = { version: '0.4.6', cell: 'KEY-ROTATE', by: 'UX', on: 'OP', at: '2026-12-05T07:25:00.000Z', kind: 'approval', about: 'security', reason: 'rotate the deploy key' };
const plain: HealBlock = { version: '0.4.6', cell: 'PLAIN', by: 'HAND-03', on: 'TC', at: '2026-12-05T07:30:00.000Z', kind: 'question', reason: 'which file?' };
const fresh: HealBlock = { ...disk, cell: 'FRESH', at: '2026-12-05T07:55:00.000Z' };
const all = [disk, judge, author, missing, money, secret, plain, fresh];

describe('RUN-DOCTOR-BLOCKS-SELF-HEAL — the shipped policy', () => {
  test('values: sender RUN-DOCTOR · 10 min before acting · 12 a tick · climb after 60 min · top COS · decisions to COS', () => {
    expect([policy.sender, policy.minAgeMin, policy.maxPerTick, policy.escalate.afterMin, policy.escalate.top, policy.decision.to])
      .toEqual(['RUN-DOCTOR', 10, 12, 60, 'COS', 'COS']);
    expect(policy.classes.map(c => [c.cls, c.action, c.to])).toEqual([
      ['disk', 'disk', 'GUARDIAN'], ['decision', 'decision', null], ['judge-wait', 'nudge', 'JUDGE-BUTLER'], ['author-handover', 'assign-owner', null], ['missing-party', 'repoint', null]]);
  });
  test('refusals: a nudge without `to` · an unknown action · a class with neither match nor missing_party', () => {
    const text = readFileSync(BLOCK_HEAL_POLICY_PATH, 'utf8');
    const bad = (from: string, to: string): unknown => parseYaml(text.replace(from, to));
    expect(() => parseBlockHealPolicy(bad(', action: nudge, to: JUDGE-BUTLER }', ', action: nudge }'))).toThrow('classes[2].to is required for nudge');
    expect(() => parseBlockHealPolicy(bad('action: repoint', 'action: reboot'))).toThrow('classes[4].action must be one of');
    expect(() => parseBlockHealPolicy(bad('missing_party: true, ', ''))).toThrow('classes[4] needs match or missing_party');
  });
});

describe('RUN-DOCTOR-BLOCKS-SELF-HEAL — 08:00, the first look', () => {
  test('each block gets its healer once · the plain question and the 5-minute-old block are left to the clock', () => {
    const steps = planBlockHeal(all, [], T('08:00'), policy, ports);
    expect(steps.map(s => [s.block.cell, s.cls, s.action, s.to, s.step])).toEqual([
      ['MINIH-DISK-ENOSPC', 'disk', 'disk', 'GUARDIAN', 0],
      ['X-RECEIPT', 'judge-wait', 'nudge', 'JUDGE-BUTLER', 0],
      ['Y-HANDOVER', 'author-handover', 'assign-owner', 'UX', 0],
      ['Z-RES', 'missing-party', 'repoint', 'GUARDIAN', 0],
      ['GPU-POD', 'decision', 'decision', 'COS', 0],
      ['KEY-ROTATE', 'decision', 'decision', 'COS', 0],
    ]);
  });

  test('the tick: two decision blocks → ONE card · the missing party is re-pointed · every step is one ledger row', () => {
    const posts: Array<[string, string, string]> = []; const repoints: Array<[string, string]> = []; const rows: HealRow[] = [];
    const r = runBlockHeal(all, [], T('08:00'), policy, ports, {
      post: (key, to, kind) => { posts.push([key, to, kind]); return true; },
      repoint: (b, to) => { repoints.push([b.cell, to]); return true; },
      record: (row) => { rows.push(row); },
    });
    expect(posts.filter(p => p[2] === 'decision')).toEqual([['block-heal:decision:0.4.6:GPU-POD:2026-12-05T07:20:00.000Z|0.4.6:KEY-ROTATE:2026-12-05T07:25:00.000Z', 'COS', 'decision']]);
    expect(posts.filter(p => p[2] === 'notice').map(p => p[1])).toEqual(['GUARDIAN', 'JUDGE-BUTLER', 'UX', 'GUARDIAN']);
    expect(repoints).toEqual([['Z-RES', 'GUARDIAN']]);
    expect(rows.map(x => [x.cell, x.action, x.to, x.ok])).toEqual([
      ['MINIH-DISK-ENOSPC', 'disk', 'GUARDIAN', true], ['X-RECEIPT', 'nudge', 'JUDGE-BUTLER', true], ['Y-HANDOVER', 'assign-owner', 'UX', true],
      ['Z-RES', 'repoint', 'GUARDIAN', true], ['GPU-POD', 'decision', 'COS', true], ['KEY-ROTATE', 'decision', 'COS', true]]);
    expect(r.line).toBe('막힌 칸 자가 치유: 열린 막힘 8 · 행동 6 (disk 1 · judge-wait 1 · author-handover 1 · missing-party 1 · decision 2)');

    // 08:30 — the same blocks, the ledger has them: nothing again (the fresh block is 35 min old now → its disk healer)
    const again = planBlockHeal(all, rows, T('08:30'), policy, ports);
    expect(again.map(s => [s.block.cell, s.action])).toEqual([['FRESH', 'disk']]);
  });
});

describe('RUN-DOCTOR-BLOCKS-SELF-HEAL — the healer stays silent', () => {
  const at0 = '2026-12-05T08:00:00.000Z';
  const row = (b: HealBlock, action: HealRow['action'], to: string, step: number, at = at0): HealRow =>
    ({ key: `${b.version}:${b.cell}:${b.at}`, at, cls: 'x', action, to, step, ok: true, cell: b.cell, version: b.version });

  test('09:00 — one step up: GUARDIAN → OP · JUDGE-BUTLER → OP · UX → OP · decision blocks never climb', () => {
    const rows = [row(disk, 'disk', 'GUARDIAN', 0), row(judge, 'nudge', 'JUDGE-BUTLER', 0), row(author, 'assign-owner', 'UX', 0), row(money, 'decision', 'COS', 0)];
    const steps = planBlockHeal([disk, judge, author, money], rows, T('09:00'), policy, ports);
    expect(steps.map(s => [s.block.cell, s.action, s.to, s.step])).toEqual([
      ['MINIH-DISK-ENOSPC', 'escalate', 'OP', 1], ['X-RECEIPT', 'escalate', 'OP', 1], ['Y-HANDOVER', 'escalate', 'OP', 1]]);
    expect(steps[0]!.why).toBe('GUARDIAN did not clear it in 60m');
  });

  test('59 minutes is not yet · after the first climb the next is COS · after COS nothing more', () => {
    expect(planBlockHeal([disk], [row(disk, 'disk', 'GUARDIAN', 0)], T('08:59'), policy, ports)).toEqual([]);
    const second = planBlockHeal([disk], [row(disk, 'disk', 'GUARDIAN', 0), row(disk, 'escalate', 'OP', 1, '2026-12-05T09:00:00.000Z')], T('10:00'), policy, ports);
    expect(second.map(s => [s.action, s.to, s.step])).toEqual([['escalate', 'COS', 2]]);
    const done = [row(disk, 'disk', 'GUARDIAN', 0), row(disk, 'escalate', 'OP', 1, '2026-12-05T09:00:00.000Z'), row(disk, 'escalate', 'COS', 2, '2026-12-05T10:00:00.000Z')];
    expect(planBlockHeal([disk], done, T('12:00'), policy, ports)).toEqual([]);
  });

  test('a healer whose parent is above the federation (OP → CEO) goes straight to COS', () => {
    const steps = planBlockHeal([disk], [row(disk, 'disk', 'OP', 0)], T('09:00'), policy, ports);
    expect(steps.map(s => [s.action, s.to, s.step])).toEqual([['escalate', 'COS', 1]]);
  });
});
