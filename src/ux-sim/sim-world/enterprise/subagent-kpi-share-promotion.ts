import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeExecution, nodePlace, readLedger,
  type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW_ISO = '2026-12-22T06:00:00.000Z';

async function invokeFedKpi(json: boolean) {
  const out: string[] = [];
  const log = console.log;
  console.log = (...args) => { out.push(args.join(' ')); };
  try {
    const code = await runFedKpiCli({ window: '1h', json }, {
      now: () => new Date(NOW_ISO),
      observeIdle: async () => null,
    });
    assert.equal(code, 0);
  } finally {
    console.log = log;
  }
  assert.equal(out.length, 1);
  return out[0]!;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-KPI-SHARE-PROMOTION',
    title: 'fed kpi shows subagent share, per-level promotion rate, and over-isolation rate',
    async run(ctx) {
      const root = ctx.universeRoot;
      const savedStateDir = process.env.ELANOUS_STATE_DIR;
      const savedStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      resetEffectiveInstanceRoot();
      try {
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });

      // C1: drive real fleet-conductor placement + autopsy + schedulerKpi -> fed kpi
      for (const [key, value] of Object.entries({ heavy_share: 0.3, min_samples: 2, raise_rate: 0.2, lower_rate: 0.5 })) {
        const res = await setOpsValue({ key: `capsule-isolation.yaml#scheduler.${key}`, value, by: 'OP', why: 'Sim fixture' }, { stateRoot: root });
        if (!res.ok) return simWorldFailure('ops-value setup failed', JSON.stringify(res));
      }

      const at = '2026-12-22T00:00:00.000Z';
      const p = loadFleetConductorPolicy();
      const ports: Partial<ConductorPorts> = {
        hosts: () => ['sim-host'],
        batchHost: hostname => ({ hostname, totalRamMb: 32768, freeRamMb: 32768, cpus: 16 }),
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: true, detail: 'sim' }),
        mergedOnMain: () => true,
        mail: () => true,
        schedulerUsage: (_batch, goalId) => ({ diskGb: 1, usedL3: goalId !== 'g-19' }),
      };
      let d: ConductorDeps = {
        dir,
        runId: 'subagent-kpi-sim',
        now: new Date(at),
        policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, subagentShare: 0 } },
        ports: ports as unknown as ConductorPorts,
      };

      const goals: Record<string, GoalRow> = {};
      for (let i = 0; i < 20; i++) {
        const tag = i < 10 ? 'verb:watch' : i < 14 ? 'repo:read' : i < 17 ? 'verb:make' : 'verb:execute';
        goals[`g-${i}`] = {
          id: `g-${i}`, title: `g-${i}`, done: '', version: 'sim', kind: 'implement', world: 'enterprise',
          priority: 'P0', route: 'goal', why: '', status: 'verified', at, attempts: 0, triedHosts: [],
          goal: `Synthetic capsule goal ${i}`, isolationTags: [tag],
        };
      }
      const save = (l: Ledger) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
      // f8310fca1a (#52091) removed waveCanary from Ledger (no fleet-wide hold).
      save({ goals, batches: {}, pregates: {} });

      for (let tick = 0; tick < 10 && Object.values(readLedger(d).goals).some(g => g.status === 'verified' || g.status === 'placed'); tick++) {
        nodePlace(d);
        const l = readLedger(d);
        for (const b of Object.values(l.batches).filter(b => b.state === 'placed')) {
          b.state = 'harvested';
          b.finishedAt = new Date(Date.parse(b.at) + 1_800_000).toISOString();
          b.produced = {};
          for (const id of b.goals) {
            l.goals[id]!.status = 'done';
            b.produced[id] = `pr:${Number(id.split('-')[1]) + 100}`;
          }
        }
        save(l);
        nodeExecution(d);
        d = { ...d, now: new Date(+d.now + 1_800_000) };
      }

      const l = readLedger(d);
      for (const escalatedId of ['g-10', 'g-14']) {
        l.goals[escalatedId]!.status = 'autopsy';
        l.goals[escalatedId]!.summary = 'workspace-tool-refused';
      }
      save(l);
      nodeAutopsy(d);
      nodeExecution(d);

      const c1Text = await invokeFedKpi(false);
      const c1Lines = c1Text.split('\n');
      assert.ok(c1Lines.includes('subagent share: 50% (10/20 · target >=70% · WARN below target)'), c1Text);
      assert.ok(c1Lines.includes('promotion rate: UNMEASURED (0/20 measured) · L0 UNMEASURED (0/10 measured) · L3 UNMEASURED (0/10 measured)'), c1Text);
      assert.ok(c1Lines.includes('over-isolation rate: 10% (1/10 L3)'), c1Text);
      const c1Json = JSON.parse(await invokeFedKpi(true)).subagentSharePromotion;
      assert.equal(c1Json.subagentSharePct, 50);
      assert.equal(c1Json.subagentShareWarn, true);
      assert.equal(c1Json.promotionPct, null);
      assert.equal(c1Json.unknownPromotionJobs, 20);
      assert.equal(c1Json.overIsolationPct, 10);
      ctx.recorder.event('fed.kpi.c1', c1Json);

      // E1: no L3 jobs -> over-isolation n/a
      rmSync(join(dir, 'ledger.json'), { force: true });
      const e1Samples: Record<string, unknown> = {};
      for (let i = 0; i < 10; i++) {
        const level = i < 5 ? 'L0' : i < 8 ? 'L1' : 'L2b';
        e1Samples[`e1/${i}`] = { level, body: 'subagent', escalated: i === 5 || i === 8, usedL3: null };
      }
      writeFileSync(join(dir, 'scheduler-ledger.json'), JSON.stringify({ samples: e1Samples, proposals: [] }));
      const e1Text = await invokeFedKpi(false);
      const e1Lines = e1Text.split('\n');
      assert.ok(e1Lines.includes('subagent share: 100% (10/10 · target >=70% · OK)'), e1Text);
      assert.ok(e1Lines.includes('promotion rate: 20% (2/10) · L0 0% (0/5) · L1 33.3% (1/3) · L2b 50% (1/2)'), e1Text);
      assert.ok(e1Lines.includes('over-isolation rate: n/a (0 L3 jobs)'), e1Text);
      const e1Json = JSON.parse(await invokeFedKpi(true)).subagentSharePromotion;
      assert.equal(e1Json.l3Jobs, 0);
      assert.equal(e1Json.overIsolationRate, null);
      ctx.recorder.event('fed.kpi.e1', e1Json);

      // E2: subagent share below 70% target -> warn row
      const e2Samples: Record<string, unknown> = {};
      for (let i = 0; i < 10; i++) {
        if (i < 5) {
          e2Samples[`e2/${i}`] = { level: i < 3 ? 'L0' : 'L1', body: 'subagent', escalated: i === 3, usedL3: null };
        } else {
          e2Samples[`e2/${i}`] = { level: 'L3', body: 'capsule', escalated: false, usedL3: i >= 7 };
        }
      }
      writeFileSync(join(dir, 'scheduler-ledger.json'), JSON.stringify({ samples: e2Samples, proposals: [] }));
      const e2Text = await invokeFedKpi(false);
      const e2Lines = e2Text.split('\n');
      assert.ok(e2Lines.includes('subagent share: 50% (5/10 · target >=70% · WARN below target)'), e2Text);
      assert.ok(e2Lines.includes('promotion rate: 10% (1/10) · L0 0% (0/3) · L1 50% (1/2) · L3 0% (0/5)'), e2Text);
      assert.ok(e2Lines.includes('over-isolation rate: 40% (2/5 L3)'), e2Text);
      const e2Json = JSON.parse(await invokeFedKpi(true)).subagentSharePromotion;
      assert.equal(e2Json.subagentShareWarn, true);
      assert.equal(e2Json.subagentSharePct, 50);
      assert.equal(e2Json.overIsolationPct, 40);
      ctx.recorder.event('fed.kpi.e2', e2Json);

      // E3: missing executionPath on finished batch & mixed missing/invalid escalated values
      rmSync(join(dir, 'scheduler-ledger.json'), { force: true });
      save({
        goals: {},
        batches: {
          bKnown: {
            id: 'bKnown', host: 'sim-host', goals: ['g1', 'g2'], at,
            finishedAt: '2026-12-22T01:00:00.000Z', state: 'harvested', account: null,
            executionPath: 'subagent',
            scheduler: {
              g1: { level: 'L0', tags: ['verb:watch'], memoryMb: 160, escalated: false },
              g2: { level: 'L1', tags: ['repo:read'], memoryMb: 160, escalated: true },
            },
          },
          bUnknownPath: {
            id: 'bUnknownPath', host: 'sim-host', goals: ['g3', 'g4'], at,
            finishedAt: '2026-12-22T02:00:00.000Z', state: 'harvested', account: null,
            scheduler: {
              g3: { level: 'L2b', tags: ['verb:make'], memoryMb: 160, escalated: false },
              g4: { level: 'L0', tags: ['verb:watch'], memoryMb: 160 },
            },
          },
        },
        pregates: {},
      });
      const e3Text = await invokeFedKpi(false);
      const e3Lines = e3Text.split('\n');
      assert.ok(e3Lines.includes('subagent share: 100% (2/2 · 2 unknown · target >=70% · OK)'), e3Text);
      assert.ok(e3Lines.includes('promotion rate: 33.3% (1/3 · 1 unknown) · L0 0% (0/1 · 1 unknown) · L1 100% (1/1) · L2b 0% (0/1)'), e3Text);
      const e3Json = JSON.parse(await invokeFedKpi(true)).subagentSharePromotion;
      assert.equal(e3Json.totalJobs, 2);
      assert.equal(e3Json.unknownBodyJobs, 2);
      assert.equal(e3Json.subagentSharePct, 100);
      assert.equal(e3Json.unknownPromotionJobs, 1);
      ctx.recorder.event('fed.kpi.e3', e3Json);

      return { ok: true };
      } finally {
        if (savedStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = savedStateDir;
        if (savedStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = savedStateSource;
        resetEffectiveInstanceRoot();
      }
    },
  },
];
