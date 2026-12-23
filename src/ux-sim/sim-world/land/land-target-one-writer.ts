// Replay the capacity controller against a fake phase ledger and devices, calling the real `pulse fast` CLI entry point.
import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, liveCaps, liveDeciderTargets, livePhasePolicy, readRows, standingTargets } from '../../../kit/op-phase/live.js';
import { loadKpiCapacityPolicy, nodeMeasure, nodeDecide, nodeAct, type KpiCapacityDeps } from '../../../res-graphs/kpi-capacity.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-TARGET-ONE-WRITER', title: 'One phase target writer across hourly capacity resumptions',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const root = join(ctx.universeRoot, 'capacity');
    mkdirSync(stateRoot, { recursive: true });
    const policy = livePhasePolicy();
    const baseMs = Date.now();
    let now = new Date(baseMs);
    const failures: string[] = [];
    const set = (by: string, untilMs: number, land?: number, green?: number) => {
      const r = decideSet({ phase: 'ACCEL', budgets: {}, by, why: 'simulation', land, green, untilMs }, policy, standingTargets(), liveCaps(policy), now, liveDeciderTargets(stateRoot));
      if (r.ok) appendRow(stateRoot, r.row);
      return r;
    };
    const current = (atMs = now.getTime()) => liveActive(stateRoot, atMs).active.targets.landsPerHour;
    if (!set('OP', baseMs + 60_000, 30).ok) failures.push('OP 30 rejected');
    const observed: number[] = [];
    let resumes = 0;
    const deps: KpiCapacityDeps = {
      root, stateRoot, now, policy: loadKpiCapacityPolicy(),
      targets: () => ({ lands: current(), greens: 10 }), measured: () => ({ lands: 5, greens: 5, from: 'fake' }),
      stageSnapshot: () => ({ stages: { test: { cap: 2, blocked: 'host-room', kpi: { waitPerSlot: 3 } } } }),
      stageOwners: () => ({ test: 'GUARDIAN' }), fast: () => null, landRows: () => [], spot: () => null, jev: null,
      openFast: (minutes, why) => {
        resumes++;
        const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot) };
        delete env.ELANOUS_CONFIG_DIR;
        const r = spawnElanousSync(['--config-dir', stateRoot, 'pulse', 'fast', '--for', `${minutes}m`, '--by', 'GUARDIAN', '--why', why], {
          cwd: REPO,
          stateDir: stateRoot,
          env,
          encoding: 'utf8',
          timeout: 30_000,
        });
        return { ok: r.status === 0, detail: String(r.stdout || r.stderr || '').slice(0, 200) };
      },
      raise: () => 'raised', raiseCard: () => true,
    };

    for (const offsetMin of [42]) {
      now = new Date(baseMs + offsetMin * 60_000);
      deps.now = now;
      nodeMeasure(deps); await nodeDecide(deps);
      const act = nodeAct(deps);
      if (act.outcome !== 'ok') failures.push(`capacity act ${act.outcome}: ${'why' in act ? act.why : ''}`);
      observed.push(current());
    }
    // Past OP's initial 1-minute window expiry: GUARDIAN's real `pulse fast` renewal must still hold 30 in ledger and active targets.
    observed.push(current(baseMs + 2 * 60_000));
    const guardian = set('GUARDIAN', baseMs + 120 * 60_000, 50);
    const cos = set('COS', baseMs + 120 * 60_000, undefined, 20);
    if (guardian.ok || cos.ok) failures.push('automatic writer accepted explicit targets');
    observed.push(current(baseMs + 2 * 60_000));

    now = new Date(baseMs + 5 * 60_000);
    if (!set('OP', baseMs + 10 * 60_000, 50).ok) failures.push('OP 50 rejected');
    deps.now = now;
    nodeMeasure(deps); await nodeDecide(deps);
    const act3 = nodeAct(deps);
    if (act3.outcome !== 'ok') failures.push(`capacity act 3 ${act3.outcome}`);
    observed.push(current(baseMs + 15 * 60_000));

    const ledgerRows = readRows(stateRoot).filter(r => r.type === 'desired').map(r => [r.by, r.targets.landsPerHour]);
    ctx.recorder.event('land.target-authority', { observed, resumes, guardianAccepted: guardian.ok, cosAccepted: cos.ok, ledgerRows });
    if (resumes !== 2) failures.push(`expected 2 capacity resumptions, got ${resumes}`);
    if (ledgerRows.filter(([by, l]) => by === 'GUARDIAN' && l === 30).length < 1) {
      failures.push(`expected GUARDIAN 30 carry row in ledger, got ${JSON.stringify(ledgerRows)}`);
    }
    if (JSON.stringify(observed) !== JSON.stringify([30, 30, 30, 50])) failures.push(`target oscillation: ${observed}`);
    return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
  },
}];
