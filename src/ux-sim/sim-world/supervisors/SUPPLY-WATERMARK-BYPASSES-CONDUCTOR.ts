import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { verifyGoal } from '../../../kit/fleet-conductor/index.js';
import { liveDeps, nodePlace, nodeVerify, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { runSupplyWatermark } from '../../../kit/supply-watermark/live.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function fail(code: string, detail: unknown): SimWorldScenarioOutcome {
  return { ok: false, diff: `${code}: ${JSON.stringify(detail)}` };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'state');
  const now = new Date('2026-12-23T00:00:00Z');
  const pipelineDir = join(root, loadPipelineCheckPolicy().run.stateDir);
  const trainDir = join(root, 'land-graph', 'train');
  mkdirSync(pipelineDir, { recursive: true });
  mkdirSync(trainDir, { recursive: true });
  writeFileSync(join(trainDir, 'hq-lane.queue'), '1|sim\n');

  const idle = { host: 'synthetic-idle', batches: 0, capsules: 0 };
  writeFileSync(join(pipelineDir, 'last.json'), JSON.stringify({
    facts: {
      at: now.toISOString(),
      measures: { placed_batches: 0, pregate_waiting: 0, pregate_greens_30m: 2 },
      idleHosts: [idle.host],
      hosts: [idle],
    },
  }));

  const fleet = liveDeps({ input: { vars: { stateRoot: root } } });
  mkdirSync(fleet.dir, { recursive: true });
  writeFileSync(join(fleet.dir, 'ledger.json'), JSON.stringify({
    goals: {
      'PINNED-CELL': {
        id: 'PINNED-CELL', version: '0.4.9', kind: 'implement', world: 'ops', priority: 'P0',
        title: 'Pinned cell', done: 'already placed', route: 'goal', why: 'existing pin',
        status: 'placed', attempts: 1, at: now.toISOString(), goal: 'pinned-goal-text',
        batch: 'existing-batch', host: 'existing-host', triedHosts: ['existing-host'],
      },
    },
    batches: {},
    pregates: {},
  }, null, 2));

  const customContract: GoalContract = {
    contract: 'goal-contract@1',
    goal: 'CUSTOM-CELL',
    core: [{
      id: 'C1',
      claim: 'custom cell claim preserved from board',
      security4: 'none',
      proof: { kind: 'sim', ref: 'supervisors/CUSTOM-CELL', status: 'new' },
    }],
    edges: [{
      id: 'E1',
      case: 'custom edge preserved',
      expect: 'pinned',
      proof: { kind: 'sim', ref: 'supervisors/CUSTOM-CELL', status: 'new' },
    }],
    sim: { device: 'supervisors', status: 'exists' },
    universe: [{
      id: 'U1',
      universe: 'test',
      event: 'custom synthetic event',
      proof: { kind: 'synthetic', ref: 'bun test src/kit/supply-watermark/supply-watermark.sim.test.ts', status: 'exists' },
    }],
  };

  const cells: ChecklistItem[] = [
    {
      id: 'PINNED-CELL', title: 'Pinned cell', status: 'yellow', priority: 'P0', owner: 'OP',
      dataPointer: { paths: ['src/pinned.ts'] }, doneCriterion: 'pinned stays placed', updatedAt: '', updatedBy: 'BRD',
    },
    {
      id: 'CUSTOM-CELL', title: 'Custom contract cell', status: 'yellow', priority: 'P0', owner: 'OP',
      dataPointer: { paths: ['src/custom.ts'] }, doneCriterion: 'custom contract used',
      contract: customContract, updatedAt: '', updatedBy: 'BRD',
    },
    {
      id: 'FALLBACK-CELL', title: 'Fallback contract cell', status: 'yellow', priority: 'P1', owner: 'OP',
      dataPointer: { paths: ['src/fallback.ts'] }, doneCriterion: 'fallback contract complete',
      updatedAt: '', updatedBy: 'BRD',
    },
  ];

  const launchedByWatermark: string[] = [];
  const launchedByConductor: string[] = [];
  let inWatermark = false;

  const unexpected = () => { throw new Error('unexpected port'); };
  const ports: ConductorPorts = {
    boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
    readBatch: () => null, pregateStart: unexpected, pregatePoll: unexpected, prView: () => null, prReady: unexpected,
    mail: () => true, openPrs: () => [],
    hosts: () => [idle.host], preemptible: () => false,
    accountPin: () => ({ account: 'synthetic-account', why: 'synthetic brain' }),
    missionAvailable: () => ({ door: 'none', why: 'sim' }),
    launch: (_host, _key, goals) => {
      const ids = goals.map(g => g.id);
      if (inWatermark) launchedByWatermark.push(...ids);
      else launchedByConductor.push(...ids);
      return { ok: true, detail: 'accepted' };
    },
  };
  const conductorPort = () => ({ ...fleet, ports });

  const world = {
    now: () => now,
    census: async () => ({ sourceErrors: [], kpi: { working: 0, byHost: {} } }),
    version: () => '0.4.9',
    boards: () => ['0.4.9'],
    openPrs: () => [],
    checklist: () => ({ items: cells }),
    pick: () => ({ host: idle.host }),
    brain: () => ({ ok: true as const }),
    conductor: conductorPort,
  } as unknown as Parameters<typeof runSupplyWatermark>[1];

  inWatermark = true;
  const line = await runSupplyWatermark(root, world);
  inWatermark = false;

  if (launchedByWatermark.length > 0) return fail('direct-launch-bypassed-conductor', { launchedByWatermark, line });

  const afterWatermark = readLedger(fleet);
  if (afterWatermark.goals['PINNED-CELL']?.status !== 'placed' || afterWatermark.goals['PINNED-CELL']?.host !== 'existing-host') {
    return fail('pinned-cell-overwritten', afterWatermark.goals['PINNED-CELL']);
  }
  const customGoal = afterWatermark.goals['CUSTOM-CELL'];
  const fallbackGoal = afterWatermark.goals['FALLBACK-CELL'];
  if (customGoal?.status !== 'written' || fallbackGoal?.status !== 'written') {
    return fail('new-cells-not-written-in-ledger', {
      custom: customGoal?.status,
      fallback: fallbackGoal?.status,
      line,
    });
  }
  if (customGoal.contract?.core[0]?.claim !== 'custom cell claim preserved from board') {
    return fail('cell-contract-ignored', customGoal.contract);
  }
  const customVerifyErrors = verifyGoal('CUSTOM-CELL', customGoal.goal ?? '', fleet.policy);
  const fallbackVerifyErrors = verifyGoal('FALLBACK-CELL', fallbackGoal.goal ?? '', fleet.policy);
  if (customVerifyErrors.length || fallbackVerifyErrors.length) {
    return fail('incomplete-contract-failed-verify', { customVerifyErrors, fallbackVerifyErrors });
  }

  // Second watermark tick must dedupe against the conductor ledger.
  inWatermark = true;
  await runSupplyWatermark(root, world);
  inWatermark = false;

  const verifyOut = nodeVerify(conductorPort());
  if (verifyOut.outcome !== 'pass') return fail('conductor-verify-failed', verifyOut);

  const placeDeps = conductorPort();
  nodePlace(placeDeps);
  if (!launchedByConductor.includes('CUSTOM-CELL') || !launchedByConductor.includes('FALLBACK-CELL')) {
    return fail('conductor-did-not-place-verified-goals', { launchedByConductor });
  }
  if (launchedByConductor.includes('PINNED-CELL')) {
    return fail('pinned-cell-relaunched', { launchedByConductor });
  }

  ctx.recorder.event('supply-watermark.conductor', {
    line,
    launchedByWatermark: launchedByWatermark.length,
    launchedByConductor,
    pinnedStatus: afterWatermark.goals['PINNED-CELL']?.status,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPPLY-WATERMARK-BYPASSES-CONDUCTOR',
  title: 'supply-watermark hands cells to the conductor ledger as written, preserves placed pins, and passes verifyGoal',
  run,
}];
