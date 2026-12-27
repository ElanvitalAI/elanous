import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readFleetEvidence, type FleetEvidence, type FleetJob } from '../../../fed-state/fleet-kpi.js';
import { subagentKpiPath } from '../../../worker/subagent-kpi.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-20T12:00:00Z');
const hour = 3_600_000;
const job = (id: string, at: number, usable = true): FleetJob => ({ id, at, usable, subagent: true,
  memoryGbHours: 2, diskGbHours: 4, promoted: false, overIsolated: false });
async function invokeLive(root: string, json: boolean) {
  const out: string[] = [];
  const log = console.log;
  const state = process.env.ELANOUS_STATE_DIR;
  const config = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root, 'flag');
  process.env.ELANOUS_STATE_DIR = root;
  console.log = (...args) => { out.push(args.join(' ')); };
  try {
    assert.equal(await runFedKpiCli({ section: 'fleet', json }, {
      now: () => new Date(now),
      observeIdle: async () => { throw Error('Fleet section must not walk the unrelated board'); },
    }), 0);
  } finally {
    console.log = log;
    if (state === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = state;
    if (config === undefined) resetElanousConfigDir();
    else setElanousConfigDir(config, source);
  }
  assert.equal(out.length, 1);
  return out[0]!;
}
async function invoke(evidence: FleetEvidence, json = true) {
  const out: string[] = [];
  const log = console.log;
  console.log = (...args) => { out.push(args.join(' ')); };
  try {
    assert.equal(await runFedKpiCli({ section: 'fleet', json }, {
      now: () => new Date(now), readFleet: () => evidence,
      observeIdle: async () => { throw Error('Fleet section must not walk the unrelated board'); },
    }), 0);
  } finally { console.log = log; }
  assert.equal(out.length, 1);
  return out[0]!;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SUBAGENT-FED-KPI-SECTION-PROOF', title: 'Fleet CLI renders measured KPI ratios and 24 hourly buckets',
    async run(ctx) {
      const jobs = Array.from({ length: 24 }, (_, i) => job(`job-${i}`, now - (24 - i) * hour));
      jobs[0] = { ...jobs[0]!, subagent: false, promoted: true, overIsolated: true, usable: false };
      const evidence = { jobs, allJobs: true };
      const k = JSON.parse(await invoke(evidence));
      assert.equal(k.section, 'fleet');
      assert.equal(k.jobs, 24);
      assert.equal(k.usableOutputs, 23);
      assert.equal(k.usablePerMemoryGbHour, 23 / 48);
      assert.equal(k.usablePerDiskGbHour, 23 / 96);
      assert.equal(k.subagentShare, 23 / 24);
      assert.equal(k.promotionRate, 1 / 24);
      assert.equal(k.overIsolationRate, 1 / 24);
      assert.equal(k.trend.length, 24);
      assert.ok(k.trend.every((r: { status: string }) => r.status === 'observed'));
      assert.match(await invoke(evidence, false), /24h trend/);

      // Exercise the actual ledger adapter rather than injecting its computed answer.
      const root = ctx.universeRoot;
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {
        batch: { finishedAt: new Date(now - hour).toISOString(), executionPath: 'subagent',
          scheduler: { goal: { level: 'L1', escalated: false } },
          outcomes: [{ goal: 'goal', class: 'pr', memoryGbHours: 2, diskGbHours: 4 }] },
      } }));
      const actual = JSON.parse(await invokeLive(root, true));
      assert.equal(actual.jobs, 1);
      assert.equal(actual.usableOutputs, 1);
      assert.equal(actual.usablePerMemoryGbHour, 0.5);
      assert.equal(actual.usablePerDiskGbHour, 0.25);
      assert.equal(actual.subagentShare, 1);
      assert.equal(actual.promotionRate, 0);
      assert.equal(actual.overIsolationRate, 0);
      assert.equal(actual.trend.length, 24);
      assert.equal(actual.trend[23].status, 'observed');
      assert.equal(actual.trend[23].usableOutputs, 1);
      assert.equal(actual.trend[22].status, 'gap');
      const liveText = await invokeLive(root, false);
      assert.match(liveText, /usable=1/);
      assert.match(liveText, /memory-output\/GBh=0\.5/);
      assert.match(liveText, /disk-output\/GBh=0\.25/);
      assert.match(liveText, /subagent-share=1/);
      assert.match(liveText, /promotion-rate=0/);
      assert.match(liveText, /over-isolation-rate=0/);
      assert.match(liveText, /GAP/);
      ctx.recorder.event('fleet.kpi', k);
      return { ok: true };
    },
  },
  {
    id: 'SUBAGENT-FED-KPI-EMPTY-L2', title: 'L2: an empty fleet section gives a recovery hint, never zero rates',
    async run(ctx) {
      const evidence = readFleetEvidence(ctx.universeRoot);
      const k = JSON.parse(await invoke(evidence));
      assert.equal(k.jobs, 0);
      assert.equal(k.subagentShare, null);
      assert.equal(k.usablePerMemoryGbHour, null);
      assert.match(k.hint, /No fleet samples/);
      assert.match(k.unavailable, /CAPSULE-HARVEST-OUTCOME-ROW/);
      assert.ok(k.trend.every((r: { status: string }) => r.status === 'gap'));
      assert.match(await invoke(evidence, false), /UNMEASURED/);
      const emptyLive = JSON.parse(await invokeLive(ctx.universeRoot, true));
      assert.equal(emptyLive.jobs, 0);
      assert.match(emptyLive.hint, /No fleet samples/);
      assert.equal(emptyLive.trend.length, 24);
      assert.ok(emptyLive.trend.every((r: { status: string }) => r.status === 'gap'));
      assert.match(await invokeLive(ctx.universeRoot, false), /No fleet samples/);
      ctx.recorder.event('fleet.empty', k);
      return { ok: true };
    },
  },
  {
    id: 'SUBAGENT-FED-KPI-TREND-GAP-L2', title: 'L2: missing history, duplicate and out-of-window events cannot invent trend',
    async run(ctx) {
      const good = job('one', now - hour);
      const jobs = [good, good, job('old', now - 25 * hour), job('future', now),
        { ...job('unknown-cost', now - hour), usable: false, memoryGbHours: undefined, diskGbHours: 0 }];
      const k = JSON.parse(await invoke({ jobs, allJobs: false }));
      assert.equal(k.jobs, 2);
      assert.equal(k.usableOutputs, 1);
      assert.equal(k.usablePerMemoryGbHour, null);
      assert.equal(k.usablePerDiskGbHour, 0.25);
      assert.equal(k.subagentShare, null);
      assert.equal(k.trend.filter((r: { status: string }) => r.status === 'gap').length, 23);
      assert.equal(k.trend[23].jobs, 2);
      // The current live source carries completions, not cost or verified output evidence.
      const file = subagentKpiPath(ctx.universeRoot);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ at: now - hour, ev: 'end', session: 'fixture', taskId: 'one', ok: true }) + '\n');
      const live = JSON.parse(await invoke(readFleetEvidence(ctx.universeRoot)));
      assert.equal(live.jobs, 1);
      assert.equal(live.usableOutputs, null);
      assert.equal(live.promotionRate, null);
      assert.match(await invoke({ jobs, allJobs: false }, false), /GAP/);
      ctx.recorder.event('fleet.gap', k);
      return { ok: true };
    },
  },
];
