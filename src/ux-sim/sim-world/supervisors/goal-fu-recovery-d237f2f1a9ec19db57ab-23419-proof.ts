// FU-RECOVERY-D237F2F1A9EC19DB57AB-23419 — A carried-split step aligns its goal text, files, and event wording with its stepContract scene
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadCellDoorPolicy, scaffoldSplitProofs } from '../../../kit/cell-door/index.js';
import { batchGoalFromRow, loadFleetConductorPolicy, nodeRead, nodeRoute, nodeVerify, nodeWrite, notePiece, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { CarriedCell } from '../../../kit/fleet-conductor/split-harvest.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const V = '9.9.25';
const PARENT = 'LAND-REPAIR-62730';
const STEP = `${PARENT}-1`;
const OLD_SCENE = 'supervisors/REPAIR-62730-CURRENT-CHECKS';
const NEW_SCENE = `supervisors/${PARENT}-C2`;
const OLD_SLUG = 'repair-62730-current-checks';
const NEW_SLUG = 'land-repair-62730-c2';

function makeParentContract(): GoalContract {
  return {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: 'Repair #62730 passes on main', security4: 'none', proof: { kind: 'sim', ref: `supervisors/GOAL-${PARENT}-PROOF`, status: 'new' } }],
    sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: 'An empty diff is refused', expect: 'pinned', proof: { kind: 'sim', ref: `supervisors/GOAL-${PARENT}-PROOF`, status: 'new' } }],
    universe: [{ id: 'U1', universe: 'test', event: 'Run the repair proof through the shipped entry', proof: { kind: 'sim', ref: `supervisors/GOAL-${PARENT}-PROOF`, status: 'new' } }],
  };
}

function makeCarriedStep(): CarriedCell {
  const oldShards = [
    `src/ux-sim/sim-world/supervisors/${OLD_SLUG}.ts`,
    `src/ux-sim/worlds/packs/supervisors/${OLD_SLUG}.yaml`,
    `src/ux-sim/worlds/expect/supervisors/${OLD_SLUG}.json`,
  ];
  const files = ['src/worker/open-rows.ts', ...oldShards];
  const doneWhen = 'After restoring the checkpoint and inspecting its history and diff, the new scene reports the results of the named focused checks against the current head.';
  const body = [
    `Split files: ${JSON.stringify(files)}`,
    `${STEP} — Resume the checkpoint and measure the current failures (sub-cell 1/2 of ${PARENT})`,
    '',
    `Done-when (cell): ${doneWhen}`,
    `Sim scene: \`eln sim new ${OLD_SCENE} --cell ${STEP} --title "Measure current checks"\` — scaffold it, fill run() with literal expectations, run it, flip its expect row to green.`,
    `Include the scaffolded proof files in the PR: ${oldShards.join(', ')}.`,
  ].join('\n');
  const contract: GoalContract = {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: doneWhen, security4: 'none', proof: { kind: 'sim', ref: OLD_SCENE, status: 'new' } }],
    sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: 'The behaviour #62730 repairs breaks on main\'s newer code, and the proof turns red', expect: 'pinned', proof: { kind: 'sim', ref: OLD_SCENE, status: 'new' } }],
    universe: [{ id: 'U1', universe: 'test', event: `Run ${OLD_SCENE} at the entry point of ${STEP}: ${doneWhen}`, proof: { kind: 'sim', ref: OLD_SCENE, status: 'new' } }],
  };
  return {
    id: STEP,
    title: 'Resume the checkpoint and measure the current failures',
    done: doneWhen,
    source: `parent:${PARENT} (FLEET-GOAL-AUTO-DECOMPOSE)`,
    body,
    predecessors: [],
    contract,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-D237F2F1A9EC19DB57AB-23419-PROOF',
    title: 'A carried-split step aligns its goal text, files, and event wording with its stepContract scene',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'hq');
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(join(repo, 'src/ux-sim/worlds/packs/supervisors'), { recursive: true });
      mkdirSync(join(repo, 'src/ux-sim/worlds/expect/supervisors'), { recursive: true });
      mkdirSync(join(repo, 'src/ux-sim/sim-world/supervisors'), { recursive: true });

      const prev = getElanousConfigDirOverride();
      const from = getElanousConfigDirOverrideSource();
      setElanousConfigDir(root);
      try {
        addItem(V, { id: PARENT, title: 'Repair #62730', priority: 'P0', dispatchKind: 'code', doneCriterion: `${PARENT} done`, contract: makeParentContract() });
        const dir = join(root, 'loop-agents', 'fleet-conductor');
        mkdirSync(dir, { recursive: true });
        const policy = loadFleetConductorPolicy();
        const now = new Date('2026-12-31T23:00:00Z');
        const split = makeCarriedStep();
        const at = now.toISOString();
        const b = 'b1';
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
          goals: {
            [PARENT]: {
              id: PARENT, version: V, kind: 'implement', world: 'supervisors', priority: 'P0', title: PARENT, done: 'd',
              route: 'goal', why: '', attempts: 0, at, triedHosts: [], goal: 'Do it.', contract: makeParentContract(),
              status: 'placed', batch: b, host: 'far',
            },
          },
          batches: {
            [b]: { id: b, host: 'far', goals: [PARENT], at, state: 'placed', account: null, executionPath: 'subagent', hostClass: 'fixed' },
          },
          pregates: {},
        }));

        const answer = { id: PARENT, workerId: 'w1', left: [], state: 'failed', summary: 'incomplete blocked · split at HQ · turns 2', split: [split] };
        const ports = {
          boards: () => [V],
          throughput: () => ({ lands: 9, target: 30 }),
          boardSet: () => true,
          boardList: () => listChecklist(V).items,
          hosts: () => ['sim-host'],
          preemptible: () => true,
          brain: async () => null,
          accountPin: () => ({ account: null, why: 'sim' }),
          mail: () => true,
          launch: () => ({ ok: true, detail: 'ok' }),
          pregateStart: () => ({ ok: true, detail: 'sim' }),
          pregatePoll: () => null,
          prView: () => null,
          prReady: () => false,
          cellAdd: () => 'added',
          pieceNote: (...asked: Parameters<typeof notePiece>) => notePiece(...asked),
          boardPredecessors: () => true,
          readBatch: (_h: string, id: string) => id === b ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [answer] }) : null,
          crossStatus: () => crossVersionStatusMap(),
          mergedPrs: () => new Set<number>(),
          mainSubjectsRead: () => [],
          mainScenes: () => new Map(),
          shipToHq: () => ({ ok: false, detail: 'sim' }),
        } as unknown as ConductorPorts;
        const deps = (): ConductorDeps => ({ dir, now, policy, ports, runId: 'sim' });

        for (let round = 0; round < 3; round++) await runConductorNode('harvest', deps());
        rmSync(join(dir, 'conductor.lock'), { force: true });
        rmSync(join(dir, 'candidates.json'), { force: true });
        await nodeRead(deps());
        nodeRoute(deps());
        await nodeWrite(deps());
        nodeVerify(deps());

        const ledgerAfter = readLedger({ dir });
        const stepGoal: GoalRow | undefined = ledgerAfter.goals[STEP];
        if (!stepGoal) return simWorldFailure('step goal was not created', JSON.stringify({ keys: Object.keys(ledgerAfter.goals), parent: ledgerAfter.goals[PARENT], item: listChecklist(V).items }));
        const goalText = stepGoal.goal ?? '';
        const files = stepGoal.files ?? [];
        const batchRow = batchGoalFromRow(stepGoal, goalText, null);

        ctx.recorder.event('step.written', {
          goalId: stepGoal.id,
          files,
          contractScenes: stepGoal.contract?.core.map(r => r.proof.kind === 'sim' ? r.proof.ref : ''),
          universeEvents: stepGoal.contract?.universe?.map(u => u.event),
        });

        // C1: Goal text, files, and universe event must name NEW_SCENE (supervisors/LAND-REPAIR-62730-C2), never OLD_SCENE.
        if (goalText.includes(OLD_SCENE) || goalText.includes(OLD_SLUG)) {
          return simWorldFailure(`C1: goal text still mentions stale split scene ${OLD_SCENE}`, goalText.slice(0, 600));
        }
        if (!goalText.includes(`eln sim new ${NEW_SCENE}`)) {
          return simWorldFailure(`C1: goal text does not instruct eln sim new ${NEW_SCENE}`, goalText.slice(0, 600));
        }
        const events = (stepGoal.contract?.universe ?? []).map(u => u.event);
        if (!events.some(e => e.includes(`Run ${NEW_SCENE} at the entry point of ${STEP}`))) {
          return simWorldFailure(`C1: contract universe event was not rewritten to ${NEW_SCENE}`, JSON.stringify(events));
        }
        if (files.some(f => f.includes(OLD_SLUG)) || !files.some(f => f.includes(`${NEW_SLUG}.ts`))) {
          return simWorldFailure(`C1: step files do not match ${NEW_SCENE}`, JSON.stringify(files));
        }

        // E1: scaffoldSplitProofs succeeds with the step's aligned files and materializes NEW_SCENE shards.
        const scaffolded = scaffoldSplitProofs(stepGoal.contract!, repo, loadCellDoorPolicy(), batchRow.files);
        assert.ok(scaffolded.some(f => f.includes(`${NEW_SLUG}.ts`)), `expected ${NEW_SLUG}.ts in ${JSON.stringify(scaffolded)}`);

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('unexpected error in proof scene', String(error instanceof Error ? error.stack ?? error.message : error));
      } finally {
        if (prev && from) setElanousConfigDir(prev, from);
        else resetElanousConfigDir();
      }
    },
  },
];
