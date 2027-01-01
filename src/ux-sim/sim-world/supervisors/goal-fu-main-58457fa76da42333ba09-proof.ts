// GOAL-FU-MAIN-58457FA76DA42333BA09-PROOF — the landed body-left-behind repair is exercised at the real fleet entry point.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveGoalFactPorts, type GoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { addItem } from '../../../release-loop/checklist.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.0.9';
const IDS = ['SIM-LOST', 'SIM-WHOLE-1', 'SIM-WHOLE-2'] as const;

interface World {
  readonly root: string;
  readonly ports: GoalFactPorts;
}

function world(root: string): World {
  for (const id of IDS) addItem(VERSION, { id, title: id, priority: 'P0', doneCriterion: 'done', body: `literal body for ${id}` });
  return { root, ports: liveGoalFactPorts(root) };
}

function place(w: World, name: string, door: 'capsule' | 'mission', bodies: GoalFactPorts['cellBodies']) {
  const dir = join(w.root, name, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const at = '2026-12-23T00:00:00.000Z';
  const sent: Record<string, string> = {};
  const goals = Object.fromEntries(IDS.map(id => [id, {
    id,
    title: id,
    done: 'done',
    version: VERSION,
    kind: 'implement',
    world: 'fleet',
    priority: 'P0',
    route: 'goal',
    why: '',
    status: 'verified',
    at,
    attempts: 0,
    triedHosts: [],
    files: [`docs/${id}.md`],
    goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n`,
  } as unknown as GoalRow]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: door }, spot: {} }, limited: {} }));

  const policy = loadFleetConductorPolicy();
  const d = {
    dir,
    runId: `scene-${name}`,
    now: new Date(at),
    policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } },
    ports: {
      hosts: () => ['sim-host'],
      preemptible: () => false,
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
      accountPin: () => ({ account: null, why: 'sim' }),
      prView: () => null,
      missionAvailable: () => ({ door: 'native', why: 'sim' }),
      ...w.ports,
      cellBodies: bodies,
      launch: (_host: string, _batch: string, rows: readonly { id: string; goal: string }[]) => {
        for (const row of rows) sent[row.id] = row.goal;
        return { ok: true, detail: 'synthetic launch' };
      },
      launchMission: (_host: string, _batch: string, text: string) => {
        sent[text.split(' ')[0]!] = text;
        return { ok: true, id: `mission-${Object.keys(sent).length}` };
      },
    } as unknown as ConductorPorts,
  } as ConductorDeps;
  for (let tick = 0; tick < 3; tick++) nodePlace({ ...d, now: new Date(Date.parse(at) + tick * 60_000) });
  return { sent, goals: readLedger(d).goals, events: readFileSync(join(dir, 'events.jsonl'), 'utf8') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-58457FA76DA42333BA09-PROOF',
  title: 'Prove the body-left-behind repair refuses only the missing goal and lets others go',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const w = world(ctx.universeRoot);
      const policy = loadFleetConductorPolicy();
      assert.equal(policy.placement.holdOwners['body-left-behind']?.owner, 'DSP', 'the landed repair has its named hold owner');

      for (const door of ['capsule', 'mission'] as const) {
        let reads = 0;
        const bodies: GoalFactPorts['cellBodies'] = version => {
          const all = new Map(w.ports.cellBodies!(version));
          if (version === VERSION && reads++ % 2 === 0) all.delete('SIM-LOST');
          return all;
        };
        const result = place(w, `body-left-${door}`, door, bodies);
        assert.deepEqual(Object.keys(result.sent).sort(), ['SIM-WHOLE-1', 'SIM-WHOLE-2'], `${door}: only goals with bodies launch`);
        assert.equal(result.goals['SIM-LOST']!.status, 'verified', `${door}: the missing-body goal stays home`);
        assert.match(result.goals['SIM-LOST']!.why, /^the goal of SIM-LOST leaves its cell body behind/);
        assert.ok(result.events.includes('"kind":"goal-body-left-behind"'), `${door}: missing-body event is recorded`);
        const open = failures(join(w.root, `body-left-${door}`)).filter(f => f.line === 'Fleet goal left its cell body behind');
        assert.deepEqual(open.map(f => f.count), [3], `${door}: repeated ticks remain one incident with count three`);
        assert.ok(open[0]!.evidence!.startsWith('SIM-LOST (0.0.9): '), `${door}: failure evidence names the literal cell and version`);
      }
      ctx.recorder.event('goal-body-proof', { entryPoint: 'nodePlace', doors: ['capsule', 'mission'], refused: 'SIM-LOST', launched: ['SIM-WHOLE-1', 'SIM-WHOLE-2'] });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'body-left-behind proof failed', diff: error instanceof Error ? error.message : String(error) };
    } finally {
      if (previous && previousSource) setElanousConfigDir(previous, previousSource);
      else resetElanousConfigDir();
    }
  },
}];
