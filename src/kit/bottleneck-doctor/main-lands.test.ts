import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/GOAL-BOTTLENECK-DOCTOR-LANDS-MISMEASURE-PROOF.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { loadDoctor, observe } from './live.js';
import { cycle } from './cycle.js';
import { decideSet } from '../op-phase/index.js';
import { appendRow, livePhasePolicy, liveCaps, standingTargets } from '../op-phase/live.js';
import { decide } from './index.js';

test('main landings proof with real Git history', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'doctor-main-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('empty main window measures zero and a failed Git read reports unmeasured', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-zero-'));
  try {
    const config = loadDoctor();
    const now = Date.parse('2026-12-18T12:00:00Z');
    const read = (status: number) => observe(root, now, config, {
      idle: async () => null, jobKindZeroSuccess: async () => [], env: {},
      gitLog(args) {
        expect(args).toContain('--first-parent');
        expect(args).toContain('origin/main');
        return { status, stdout: '' };
      },
    });
    const empty = await read(0);
    expect(empty.metrics.lands_per_hour).toBe(0);
    expect(empty.probes?.git_lands?.ok).toBe(true);
    const blind = await read(1);
    expect(blind.metrics.lands_per_hour).toBeNull();
    const report = cycle(root, blind, undefined, null, config.policy, { prescribe() {}, notice() {}, settle() {} });
    expect(report).toMatchObject({ outcome: 'unmeasured', landsSource: 'git:origin/main --first-parent' });
    expect(report.missing).toContain('lands_per_hour');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('phase land target also governs the observed capacity table', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-phase-'));
  try {
    const now = Date.parse('2026-12-17T04:05:00Z');
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: 'phase target' }, policy, standingTargets(), liveCaps(policy), new Date(now - 60_000));
    if (!set.ok) throw new Error('phase setup refused');
    appendRow(root, set.row);
    const config = loadDoctor();
    expect(config.targets.landsPerHour).toBe(50);
    const stdout = Array.from({ length: 30 }, (_, i) => `${new Date(now - 120_000).toISOString()}\0${i.toString(16).padStart(40, '0')}\0land\0\0`).join('');
    const observed = await observe(root, now, config, { idle: async () => null, jobKindZeroSuccess: async () => [], env: {}, gitLog: () => ({ status: 0, stdout }) });
    expect(observed.metrics['target:lands_per_hour']).toBe(30);
    expect(observed.metrics.lands_per_hour).toBe(30);
    expect(observed.capacity?.stages.find(s => s.id === 'land')?.target).toBe(30);
    expect(decide(observed, config.policy, config.risk, config.targets, config.owners).candidates.some(c => c.cause_key === 'stage-capacity:land')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
