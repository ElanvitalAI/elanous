import { expect, test } from 'bun:test';
import { classify, decisionsFromInbox, loadOpDecide, planWorktreeSweep } from './index.js';

const p = loadOpDecide();
const d = (kind: string, o: Record<string, unknown> = {}) => ({ key: 'k', kind, subject: 'GATE-DESK', why: 'w', evidence: 'e', source: 'inbox' as const, ...o });

test('the shipped op-decide policy loads and every case kind is an act', () => {
  expect(p.self).toBe('OP-DECIDE');
  for (const kinds of Object.values(p.cases)) for (const k of kinds) expect(p.acts[k]).toBeDefined();
});

test('classify fails closed: unknown kind · critical tag · money var · crown unreadable · door vars missing → critical', () => {
  expect(classify(d('promote'), p, false).tier).toBe('critical');
  expect(classify(d('order', { tags: ['security'] }), p, false).tier).toBe('critical');
  expect(classify(d('kpi', { vars: { phase: 'A', land: '1', green: '1', why: 'x', budget_or: '900' } }), p, false).tier).toBe('critical');
  expect(classify(d('kpi', { vars: { phase: 'A', land: '1', green: '1', why: 'x' } }), p, null).tier).toBe('critical');
  expect(classify(d('kpi', { vars: { phase: 'A' } }), p, false).tier).toBe('critical');
  expect(classify(d('relaunch'), p, false).tier).toBe('critical'); // no trigger var
  expect(classify(d('relaunch', { vars: { trigger: 'gate-desk-agent' } }), p, false).tier).toBe('act');
  expect(classify(d('org'), p, false).tier).toBe('proposal');
});

test('an inbox case orders the sub deputy (delegated: the sender deputy) · an unknown case is unknown', () => {
  const dep = (a: string) => ({ 'TRAIN-MANAGER': 'JUDGE-BUTLER', GUARDIAN: 'RUN-DOCTOR' } as Record<string, string>)[a] ?? null;
  expect(decisionsFromInbox({ at: '', from: 'TC', key: 'breach:TRAIN-MANAGER', body: 'b' }, p, dep).map(x => `${x.kind}:${x.subject}`)).toEqual(['relaunch:TRAIN-MANAGER', 'order:JUDGE-BUTLER']);
  expect(decisionsFromInbox({ at: '', from: 'GUARDIAN', key: 'delegated:rx-1', body: 'b' }, p, dep).map(x => `${x.kind}:${x.subject}`)).toEqual(['order:RUN-DOCTOR']);
  expect(decisionsFromInbox({ at: '', from: 'X', key: 'nope', body: 'b' }, p, dep)[0]!.kind).toBe('unknown');
});

test('worktree sweep keeps anything not provably safe and caps per tick', () => {
  const old = 0; const now = 10 * 24 * 3_600_000;
  const w = (n: number, o: Record<string, unknown> = {}) => ({ path: `/s/wt/${n}`, branch: `b${n}`, clean: true, lastUsedMs: old + n, cwdInside: false, primary: false, ...o });
  const many = Array.from({ length: p.worktree_sweep.per_tick_max + 3 }, (_, n) => w(n));
  const r = planWorktreeSweep([...many, w(900, { clean: null }), w(901, { lastUsedMs: null }), w(902, { branch: null })], p, now);
  expect(r.remove.length).toBe(p.worktree_sweep.per_tick_max);
  expect(r.remove[0]!.path).toBe('/s/wt/0');
  expect(r.keep).toEqual({ 'status-unreadable': 1, recent: 1, 'detached-or-unreadable': 1, 'per-tick-cap': 3 });
});
