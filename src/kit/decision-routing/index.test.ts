// DECISION-TIERS-COORDINATOR-OWN (대표 12-02 14:4x) — kit/decision-routing: the kind → owner table, the signal heads the old
// producers already have, the crown categories that stay first_class, the self-fallback, and fail-open to today's L0.
// Expected owners are literals (rule 11) — the same table 내부 문서 `DECISION-TIERS` §2 states.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  escalationOwner, foldSignal, groupByRoute, kindOfSignal, ladderNext, loadDecisionRouting, ownersPrimer, parseDecisionRouting, routeDecision, routeHead,
} from './index.js';

const live = () => { const r = loadDecisionRouting(); if (!r) throw new Error('graphs/policies/decision-routing.yaml unreadable'); return r; };

describe('the live policy parses and names the owners of DECISION-TIERS §2', () => {
  test('schema · no structural errors · every tier present', () => {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const text = readFileSync(join(import.meta.dir, '../../../graphs/policies/decision-routing.yaml'), 'utf8');
    const { routing, errors } = parseDecisionRouting(text);
    expect(errors).toEqual([]);
    expect(routing!.tierDueMin).toEqual({ auto: 0, delegated: 30, first_class: 30 });
  });
  test('kind → owner · tier (literals)', () => {
    const r = live();
    const row = (k: string) => { const x = r.kinds.get(k)!; return [x.tier, x.owner]; };
    expect(row('capacity-knob')).toEqual(['auto', 'COS']);
    expect(row('hand-health')).toEqual(['auto', 'RUN-DOCTOR']);
    expect(row('hand-assign')).toEqual(['delegated', 'DSP']);
    expect(row('board-priority')).toEqual(['delegated', 'BRD']);
    expect(row('land-slot')).toEqual(['delegated', 'TRAIN-MANAGER']);
    expect(row('gate-capacity')).toEqual(['delegated', 'GATE-DESK']);
    expect(row('resource')).toEqual(['delegated', 'GUARDIAN']);
    expect(row('llm-supply')).toEqual(['delegated', 'GUARDIAN']);
    expect(row('judge')).toEqual(['delegated', 'JUDGE-BUTLER']);
    expect(row('release')).toEqual(['delegated', 'RELEASE-ROCKET']);
    expect(row('tech')).toEqual(['delegated', 'TC']);
    expect(row('ux-surface')).toEqual(['delegated', 'UX']);
    expect(row('brand-copy')).toEqual(['delegated', 'MK']);
    for (const k of ['org', 'kpi', 'liaison', 'phase', 'budget-over']) expect(row(k)).toEqual(['first_class', 'OP']);
    expect(row('crown')).toEqual(['first_class', 'CROWN']);
  });
});

describe('routeDecision', () => {
  test('a coordinator kind leaves OP for its owner · head names tier, owner, due', () => {
    const route = routeDecision(live(), { kind: 'hand-assign', from: 'HAND-07', fallback: 'OP' });
    expect([route.to, route.tier, route.dueMin, route.rerouted]).toEqual(['DSP', 'delegated', 10, true]);
    expect(routeHead(route)).toBe('[결정 · 위임 hand-assign → DSP · 10분] ');
  });
  test('a crown category is first_class through OP whatever the kind', () => {
    for (const category of ['money', 'security', 'secret', 'irreversible', 'publish']) {
      const route = routeDecision(live(), { kind: 'hand-assign', category, from: 'TC', fallback: 'OP' });
      expect([route.to, route.tier, route.rerouted]).toEqual(['OP', 'first_class', false]);
    }
  });
  test('no kind · unknown kind · unknown signal · no policy → the fallback (today\'s L0), never empty', () => {
    expect(routeDecision(live(), { fallback: 'OP' }).to).toBe('OP');
    expect(routeDecision(live(), { kind: 'no-such-kind', fallback: 'OP' }).to).toBe('OP');
    expect(routeDecision(live(), { signal: 'assign-failed:live-writer:#301', fallback: 'TC' }).to).toBe('TC');
    expect(routeDecision(null, { kind: 'hand-assign', fallback: 'OP' })).toMatchObject({ to: 'OP', tier: 'unrouted', rerouted: false });
    expect(routeDecision(null, { fallback: '' }).to).toBe('OP');
  });
  test('never back to its own sender — self_fallback, else the fallback', () => {
    expect(routeDecision(live(), { kind: 'llm-supply', from: 'GUARDIAN', fallback: 'OP' }).to).toBe('RUN-DOCTOR');
    expect(routeDecision(live(), { kind: 'voice-folded', from: 'RUN-DOCTOR', fallback: 'OP' }).to).toBe('TC');
    expect(routeDecision(live(), { kind: 'hand-assign', from: 'DSP', fallback: 'OP' }).to).toBe('OP');
  });
  test('steward exception reasons (signals) → the decision owner', () => {
    const to = (signal: string) => routeDecision(live(), { signal, fallback: 'OP' }).to;
    expect(to('claim-for-failed:work next: CliUserError: 잘못된 담당: HAND-CC-1')).toBe('DSP');
    expect(to('reclaim-failed:x')).toBe('DSP');
    expect(to('assign-not-picked')).toBe('DSP');
    expect(to('wake-not-answered:3x')).toBe('RUN-DOCTOR');
    expect(to('wake-failed:wip-1:seat assign')).toBe('RUN-DOCTOR');
    expect(to('pregate-stuck')).toBe('TRAIN-MANAGER');
    expect(to('cut-readiness:P0-open=2:in=40m')).toBe('RELEASE-ROCKET');
    expect(to('vm-pressure')).toBe('GUARDIAN');
    expect(to('idle 16m')).toBe('OP');
  });
  test('a folded voice: an LLM cause → GUARDIAN (llm-supply) · else RUN-DOCTOR (voice-folded)', () => {
    const r = live();
    expect(kindOfSignal(r, foldSignal('LLM 오류 LLM API 401: {"error":'))).toBe('llm-supply');
    expect(kindOfSignal(r, foldSignal('LLM 없음'))).toBe('llm-supply');
    expect(kindOfSignal(r, foldSignal('수준 L1'))).toBe('voice-folded');
    expect(kindOfSignal(r, foldSignal('중복(같은 내용 1시간 안)'))).toBe('voice-folded');
    expect(routeDecision(r, { signal: foldSignal('LLM 오류 x'), from: 'JUDGE-BUTLER', fallback: 'JUD' }).to).toBe('GUARDIAN');
    expect(routeDecision(r, { signal: foldSignal('LLM 오류 x'), from: 'GUARDIAN', fallback: 'OP' }).to).toBe('RUN-DOCTOR');
    expect(routeDecision(r, { signal: foldSignal('수준 L1'), from: 'JUDGE-BUTLER', fallback: 'JUD' }).to).toBe('RUN-DOCTOR');
  });
});

describe('escalationOwner · ladderNext · ownersPrimer', () => {
  test('an LLM voice may name a table owner or OP — not itself, not CROWN, not a stranger', () => {
    const r = live();
    expect(escalationOwner(r, 'tc', 'DSP')).toBe('TC');
    expect(escalationOwner(r, 'TRAIN-MANAGER', 'DSP')).toBe('TRAIN-MANAGER');
    expect(escalationOwner(r, 'OP', 'DSP')).toBe('OP');
    expect(escalationOwner(r, 'DSP', 'DSP')).toBeNull();
    expect(escalationOwner(r, 'CROWN', 'DSP')).toBeNull();
    expect(escalationOwner(r, 'HAND-07', 'DSP')).toBeNull();
    expect(escalationOwner(r, undefined, 'DSP')).toBeNull();
    expect(escalationOwner(null, 'TC', 'DSP')).toBeNull();
  });
  test('ladder: owner → up → OP → CROWN → top', () => {
    const ups: Record<string, string> = { 'GATE-DESK': 'GUARDIAN', 'TRAIN-MANAGER': 'TC', GUARDIAN: 'OP', TC: 'OP' };
    const upOf = (a: string) => ups[a] ?? null;
    expect(ladderNext('GATE-DESK', upOf)).toBe('GUARDIAN');
    expect(ladderNext('GUARDIAN', upOf)).toBe('OP');
    expect(ladderNext('TRAIN-MANAGER', upOf)).toBe('TC');
    expect(ladderNext('NOBODY', upOf)).toBe('OP');
    expect(ladderNext('OP', upOf)).toBe('CROWN');
    expect(ladderNext('CROWN', upOf)).toBeNull();
  });
  test('the prompt primer names delegated owners in one short line', () => {
    const line = ownersPrimer(live());
    // 출처: 내부 문서 `DECISION-TIERS` §5 — ownersPrimer one-line cap (prompt cache · primer budget)
    expect(line.length).toBeLessThanOrEqual(260);
    for (const owner of ['DSP', 'TRAIN-MANAGER', 'GUARDIAN', 'JUDGE-BUTLER', 'TC']) expect(line).toContain(`→${owner}`);
    expect(line).not.toContain('→OP');
    expect(ownersPrimer(null)).toBe('');
  });
});

describe('parse errors are named (lint is fail-closed)', () => {
  test('bad tier · missing owner · unknown signal kind · bad regex', () => {
    const { routing, errors } = parseDecisionRouting([
      'schema: decision-routing/1',
      'tiers: { auto: { due_min: 0 }, delegated: { due_min: 30 }, first_class: { due_min: 30 } }',
      'kinds:',
      '  a: { tier: sometimes, owner: X }',
      '  b: { tier: auto }',
      '  c: { tier: auto, owner: dsp }',
      'signals:',
      "  - { match: '^x', kind: nope }",
      "  - { match: '([', kind: c }",
    ].join('\n'));
    expect(errors).toEqual([
      'kinds.a.tier: one of auto|delegated|first_class',
      'kinds.b.owner: required',
      'signals[0]: unknown kind nope',
      'signals[1]: bad regex ([',
    ]);
    expect(routing!.kinds.get('c')!.owner).toBe('DSP');
  });
  test('an unreadable file → null (callers keep their old target)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dr-'));
    const p = join(dir, 'x.yaml'); writeFileSync(p, 'schema: [');
    expect(loadDecisionRouting(p)).toBeNull();
    expect(loadDecisionRouting(join(dir, 'missing.yaml'))).toBeNull();
  });
});

describe('groupByRoute — the steward HQ card split', () => {
  test('rows split by owner in first-seen order · null / fallback stays with the fallback', () => {
    const rows = [{ r: 'claim-for-failed:x' }, { r: 'pregate-stuck' }, { r: 'escalate-me' }, { r: 'claim-for-failed:y' }, { r: 'new-thing' }];
    const table: Record<string, string> = { 'claim-for-failed': 'DSP', 'pregate-stuck': 'TRAIN-MANAGER', 'escalate-me': 'OP' };
    const g = groupByRoute(rows, x => table[x.r.split(':')[0]!] ?? null, 'OP');
    expect([...g].map(([to, rs]) => [to, rs.map(x => x.r)])).toEqual([
      ['DSP', ['claim-for-failed:x', 'claim-for-failed:y']],
      ['TRAIN-MANAGER', ['pregate-stuck']],
      ['OP', ['escalate-me', 'new-thing']],
    ]);
    expect(groupByRoute([], () => 'DSP', 'OP').size).toBe(0);
  });
});
