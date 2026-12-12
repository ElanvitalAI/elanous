// Replay the captured screens through the same read-only port and sweep used by the live node.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSweepState } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { sweepTui } from '../../elan-sim/sweep/sweep.js';
import type { ElsPort } from '../../elan-sim/sweep/tui.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SWEEP-TUI',
  title: 'Replay TC pane freeze and TUI observation edges',
  async run(ctx) {
    const policy = loadSweepPolicy();
    const now = new Date('2026-12-12T07:00:00Z');
    const prev = readSweepState(join(ctx.universeRoot, 'state.json'));
    const fixture = (name: string) => readFileSync(join(import.meta.dir, '../../elan-sim/sweep/fixtures/tui', `${name}.txt`), 'utf8').split('\n').slice(1).join('\n');
    const screen = join(ctx.universeRoot, 'pane.txt');
    writeFileSync(screen, fixture('tc-stall-suspect'));
    const calls: string[] = [];
    const port: ElsPort = {
      ls: () => { calls.push('ls'); return { panes: [{ pane: 'p1', seat: 'TC', state: 'WORKING' }] }; },
      read: pane => { calls.push(`read:${pane}`); return readFileSync(screen, 'utf8'); },
    };
    const sweep = (state = prev, time = now) => sweepTui(policy, { port, prev: state, actionless: new Set(), now: time });
    const first = sweep();
    const missing = sweepTui(policy, { port: { ls: () => null, read: () => { throw new Error('unexpected read'); } }, prev, actionless: new Set(), now });
    const later = new Date('2026-12-12T09:00:00Z');
    const same = sweep({ ...prev, screens: first.carry!.screens! }, later);
    writeFileSync(screen, fixture('dsp-clean'));
    const changed = sweep({ ...prev, screens: first.carry!.screens! }, later);
    const checks: Record<string, boolean> = {
      fixture: first.status === 'ok' && first.findings.length === 1 && first.findings[0]?.shape === 'tui-stall-suspect' && first.findings[0]?.elan === 'TC' && first.findings[0]?.evidence.includes('KPI 위반 ⊕ 행동 창 안 0') === true,
      missing: missing.status === 'skipped' && missing.findings.length === 0,
      unchanged: same.findings.some(f => f.shape === 'tui-unchanged'),
      reset: !changed.findings.some(f => f.shape === 'tui-unchanged') && changed.carry?.screens?.p1?.since === '2026-12-12T09:00:00.000Z',
      readonly: JSON.stringify(calls) === JSON.stringify(['ls', 'read:p1', 'ls', 'read:p1', 'ls', 'read:p1']),
    };
    ctx.recorder.event('tui-replay', { checks, shapes: first.findings.map(f => f.shape), calls });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `Failed checks: ${failed.join(', ')}` } : { ok: true };
  },
}];
