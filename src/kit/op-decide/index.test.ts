import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupLoadCauses, loadMandate } from '../op-mandate/index.js';
import { postToDecideInbox } from './live.js';
import { classify, decisionsFromInbox, loadOpDecide, planWorktreeSweep } from './index.js';
import { setOpKnob } from './knobs.js';
import { runCeoTick } from '../op-mandate/live.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/ops/op-decide-values-in-ledger.js';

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
  const w = (n: number, o: Record<string, unknown> = {}) => ({ path: `/s/wt/${n}`, branch: `b${n}`, clean: true, lastUsedMs: old + n, cwdInside: false, settled: true, primary: false, ...o });
  const many = Array.from({ length: p.worktree_sweep.per_tick_max + 3 }, (_, n) => w(n));
  const r = planWorktreeSweep([...many, w(900, { clean: null }), w(901, { lastUsedMs: null }), w(902, { branch: null })], p, now);
  expect(r.remove.length).toBe(p.worktree_sweep.per_tick_max);
  expect(r.remove[0]!.path).toBe('/s/wt/0');
  expect(r.keep).toEqual({ 'status-unreadable': 1, recent: 1, 'detached-or-unreadable': 1, 'per-tick-cap': 3 });
});

test('inputs.kpi_tree.fresh_min is disallowed as an OP knob because liveFacts/ceoTick do not consume it', async () => {
  const base = loadMandate();
  expect('inputs.kpi_tree.fresh_min' in base.ledger_ranges).toBe(false);
  const overridden = loadMandate(undefined, [{
    kind: 'knob', id: 'GUARDIAN:op-mandate.inputs.kpi_tree.fresh_min:2026-12-19T00:00:00Z',
    elan: 'GUARDIAN', knob: 'op-mandate.inputs.kpi_tree.fresh_min', from: 60, to: 15, clamp: [15, 120],
    at: '2026-12-19T00:00:00Z', reason: 'test', status: 'kept', verify_at: '2026-12-19T00:00:00Z',
    revert_if: '', why: 'test', clamped: false,
  }]);
  expect(overridden.inputs.kpi_tree!.fresh_min).toBe(base.inputs.kpi_tree!.fresh_min);
  const root = mkdtempSync(join(tmpdir(), 'op-decide-knob-kpi-'));
  try {
    await expect(setOpKnob(root, 'op-mandate.inputs.kpi_tree.fresh_min', 30, 'test')).rejects.toThrow('Unknown OP knob');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('real CEO overload tick uses ledger deadline and preserves capped decisions for the next tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-ledger-'));
  const now = Date.now();
  try {
    const mandate = loadMandate();
    for (const file of mandate.inputs.guardian_diagnosis?.files ?? []) {
      const path = join(root, file); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '{}');
    }
    for (const file of Object.values(mandate.inputs.elan_reports?.elans ?? {})) {
      const path = join(root, 'loop-agents', file); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '{}');
    }
    await setOpKnob(root, 'op-mandate.order_due_min', 12, 'test', new Date(now));
    await setOpKnob(root, 'op-decide.per_tick_max', 1, 'test', new Date(now));
    const sent: string[][] = [];
    const swept: string[] = [];
    const door = (argv: readonly string[]) => { sent.push([...argv]); return { rc: 0, out: 'ok' }; };
    const decide = { crownConflict: () => false, deputyOf: () => null, triggerOf: () => null,
      worktrees: (seat: string) => { swept.push(seat); return { repo: `/s/${seat}`, list: [{ path: `/s/${seat}/wt`, branch: 'b', clean: true, lastUsedMs: now - 7 * 86_400_000, cwdInside: false, settled: true, primary: false }] }; } };
    const facts = { fedKpi: () => ({ landedPerHour: 1000, aux: { greens: 1000 } }), loadPerCpu: () => 3,
      hqCauses: () => [{ cause: 'worktrees', subject: 'OP', value: 164, costPerRun: 4.1, runsPerHour: 40 }, { cause: 'worktrees', subject: 'TC', value: 140, costPerRun: 3.5, runsPerHour: 40 }, { cause: 'tests-gates', value: 3, costPerRun: 0.3, runsPerHour: 10 }] };
    const first = await runCeoTick({ root, nowMs: now, version: '0.4.19', door, ports: facts, decide });
    expect(first.heal?.symptom).toBe('hq-overload');
    expect(sent.some(a => a[0] === 'msg' && a[1] === 'post' && a.includes('GATE-DESK') && a.includes('act:tests-gates-offload') && a.some(v => v.includes('기한 12분')))).toBe(true);
    expect((first.decide as { rows: { kind: string; subject: string }[] }).rows.some(r => r.kind === 'worktree-sweep' && r.subject === 'OP')).toBe(true);
    expect((first.decide as { deferred: number }).deferred).toBe(1);
    expect(swept).toEqual(['OP']);
    const second = await runCeoTick({ root, nowMs: now + 60_000, version: '0.4.19', door, ports: { ...facts, loadPerCpu: () => 0 }, decide });
    expect((second.decide as { deferred: number }).deferred).toBe(0);
    expect((second.decide as { rows: { kind: string; subject: string }[] }).rows.some(r => r.kind === 'worktree-sweep' && r.subject === 'TC')).toBe(true);
    expect(swept).toEqual(['OP', 'TC']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real grouped overload causes consume the ledger tick budget before the inbox', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-grouped-'));
  const now = Date.now();
  try {
    const m = loadMandate();
    for (const file of m.inputs.guardian_diagnosis?.files ?? []) {
      const path = join(root, file); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '{}');
    }
    for (const file of Object.values(m.inputs.elan_reports?.elans ?? {})) {
      const path = join(root, 'loop-agents', file); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '{}');
    }
    await setOpKnob(root, 'op-mandate.order_due_min', 12, 'test', new Date(now));
    await setOpKnob(root, 'op-decide.per_tick_max', 1, 'test', new Date(now));
    postToDecideInbox(root, { at: new Date(now).toISOString(), from: 'TC', key: 'queued', body: 'test', ask: { kind: 'relaunch', subject: 'TC', vars: { trigger: 'example' } } });
    const sent: string[][] = [];
    const door = (argv: readonly string[]) => { sent.push([...argv]); return { rc: 0, out: 'ok' }; };
    const decide = { crownConflict: () => false, deputyOf: () => null, triggerOf: () => 'example',
      worktrees: (seat: string) => ({ repo: `/s/${seat}`, list: [{ path: `/s/${seat}/wt`, branch: 'b', clean: true, lastUsedMs: now - 7 * 86_400_000, cwdInside: false, settled: true, primary: false }] }) };
    const facts = { fedKpi: () => ({ landedPerHour: 1000, aux: { greens: 1000 } }), loadPerCpu: () => 3,
      hqCauses: (mandate: typeof m) => [{ cause: 'worktrees', subject: 'OP', value: 164, costPerRun: 4.1, runsPerHour: 40 }, ...groupLoadCauses(mandate.hq_overload, [{ pcpu: 300, cmd: 'bun test' }], []).map(c => ({ ...c, costPerRun: c.value, runsPerHour: 1 }))] };
    const first = await runCeoTick({ root, nowMs: now, version: '0.4.19', door, ports: facts, decide });
    expect(first.heal?.symptom).toBe('hq-overload');
    expect(sent.some(a => a[0] === 'msg' && a[1] === 'post' && a.includes('GATE-DESK') && a.includes('act:tests-gates-offload') && a.some(v => v.includes('기한 12분')))).toBe(true);
    expect((first.decide as { rows: { kind: string; subject: string }[] }).rows.map(r => [r.kind, r.subject])).toEqual([['worktree-sweep', 'OP']]);
    expect((first.decide as { deferred: number }).deferred).toBe(1);
    const second = await runCeoTick({ root, nowMs: now + 60_000, version: '0.4.19', door, ports: { ...facts, loadPerCpu: () => 0 }, decide });
    expect((second.decide as { rows: { kind: string; subject: string }[] }).rows.map(r => [r.kind, r.subject])).toEqual([['relaunch', 'TC']]);
    expect((second.decide as { deferred: number }).deferred).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ledger simulation observes real CEO orders and deferred tick decisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ledger-sim-'));
  const events: { name: string; data: any }[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } };
    const result = await simWorldScenarios[0]!.run(ctx as never);
    expect(result).toEqual({ ok: true });
    const metrics = events.find(e => e.name === 'simkit.metric')?.data;
    expect(metrics?.stopped).toEqual({ probes: 0, removes: 0, reason: 'Worktree sweep disabled by GUARDIAN' });
    expect([metrics?.probes, metrics?.removes]).toEqual([1, 1]);
    const observed = events.find(e => e.name === 'op.ceo-tick.ledger-proof')?.data;
    expect(observed?.symptom).toBe('hq-overload');
    expect(observed?.order).toContain('기한 12분');
    expect(observed?.first).toEqual(['OP']);
    expect(observed?.deferred).toBe(1);
    expect(observed?.second).toEqual(['TC']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
