// ALREADY-BUILT-CELL-NOT-LAUNCHED — A cell with a landed PR and green GOAL-<cell>-PROOF on main is not launched again and awaits adjudication.
// Exercises the real fleet-conductor tick (nodeRead -> nodeRoute -> nodeWrite -> nodeVerify -> nodePlace), liveMainScenes, and cellBusyWhy.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import {
  liveMainScenes,
  loadFleetConductorPolicy,
  nodePlace,
  nodeRead,
  nodeRoute,
  nodeVerify,
  nodeWrite,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const VERSION = '0.4.28';
const NOW = new Date('2026-12-25T12:00:00.000Z');

interface TickEventRow {
  readonly kind?: string;
  readonly at?: string;
  readonly skipped?: Record<string, string>;
  readonly dropped?: Record<string, string>;
}

async function runCycle(
  ctx: SimWorldScenarioContext,
  tag: string,
  failMidway: boolean,
): Promise<{
  root: string;
  launched: string[];
  skipped: Record<string, string>;
  dropped: Record<string, string>;
  boardSetCalls: number;
  ledgerGoals: string[];
}> {
  const root = mkdtempSync(join(ctx.universeRoot, `abcnl-${ctx.seed}-${ctx.engine}-${tag}-`));
  const repo = join(root, 'remote');
  const hq = join(root, 'hq');
  const dir = join(root, 'conductor');
  mkdirSync(repo, { recursive: true });
  mkdirSync(hq, { recursive: true });
  mkdirSync(dir, { recursive: true });

  const git = gitAt(repo);
  const runGit = (...args: string[]) => {
    const r = git(['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args]);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  };

  try {
    runGit('init', '-q', '-b', 'main');
    runGit('init', '-q', hq);
    runGit('-C', hq, 'remote', 'add', 'origin', repo);

    const land = (pack: string, id: string, expectation: 'green' | 'red' | 'none' = 'green') => {
      const slug = id.toLowerCase();
      const files: Record<string, string> = {
        [`src/ux-sim/worlds/packs/${pack}/${slug}.yaml`]: `schema: 1\nworld: ${pack}\nscenarios:\n  - id: ${id}\n    module: src/ux-sim/sim-world/${pack}/${slug}.ts\n`,
      };
      if (expectation !== 'none') {
        files[`src/ux-sim/worlds/expect/${pack}/${slug}.json`] = JSON.stringify(
          { schema: 1, entries: { [`${pack}/${id}`]: { reason: 'sim', expect: expectation } } },
          null,
          2,
        );
      }
      for (const [rel, content] of Object.entries(files)) {
        const full = join(repo, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
      runGit('add', '-A');
      runGit('commit', '-qm', id);
    };

    // Seed synthetic main scenes:
    // - GOAL-SIM-RENAMED-PROOF: green on main, cell has landed PR #70001 (C1 + U1)
    // - GOAL-SIM-NO-PR-PROOF: green on main, cell has no PR (E1.1)
    // - GOAL-SIM-OPEN-ONLY-PROOF: green on main, cell has only unmerged PR #70002 (E1.2)
    // - GOAL-SIM-RED-PROOF: red on main, cell has landed PR #70001 (E1.4)
    // - SIM-LANDED-NO-SCENE: no proof scene on main, cell has landed PR #70001 (E1.3)
    land('supervisors', 'GOAL-SIM-RENAMED-PROOF', 'green');
    land('supervisors', 'GOAL-SIM-NO-PR-PROOF', 'green');
    land('supervisors', 'GOAL-SIM-OPEN-ONLY-PROOF', 'green');
    land('supervisors', 'GOAL-SIM-RED-PROOF', 'red');

    if (failMidway) {
      throw new Error('simulated mid-way failure');
    }

    const ids = ['SIM-RENAMED', 'SIM-BETWEEN', 'SIM-NO-PR', 'SIM-OPEN-ONLY', 'SIM-RED', 'SIM-LANDED-NO-SCENE'];
    const evidenceByCell: Record<string, string> = {
      'SIM-RENAMED': '#70001',
      'SIM-BETWEEN': '#70001',
      'SIM-OPEN-ONLY': '#70002',
      'SIM-RED': '#70001',
      'SIM-LANDED-NO-SCENE': '#70001',
    };
    const board: BoardItem[] = ids.map(id => ({
      id,
      title: `${id} title`,
      status: 'yellow',
      priority: 'P0',
      doneCriterion: `${id} works`,
      owner: 'OP',
      dispatchKind: 'code',
      contract: simCellContract(id),
      ...(evidenceByCell[id] ? { evidence: evidenceByCell[id] } : {}),
    }));

    const launched: string[] = [];
    let boardSetCalls = 0;
    const policy = loadFleetConductorPolicy();
    const ports = {
      boards: () => [VERSION],
      throughput: () => ({ lands: 9, target: 30 }),
      boardList: () => board,
      boardSet: () => {
        boardSetCalls++;
        return true;
      },
      brain: async () => null,
      hosts: (purpose: string) => (purpose === 'ta-launch' ? ['spot-1', 'spot-2', 'spot-3', 'spot-4', 'spot-5'] : []),
      preemptible: () => true,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, _branch: string, goals: ReadonlyArray<{ id: string }>) => {
        launched.push(...goals.map(g => g.id));
        return { ok: true, detail: 'sim' };
      },
      readBatch: () => null,
      pregateStart: () => ({ ok: true, detail: 'sim' }),
      pregatePoll: () => null,
      prView: () => null,
      prReady: () => false,
      mail: () => false,
      openPrs: () => [],
      mainScenes: () => liveMainScenes(hq, policy),
      mergedOnMain: (pr: number) => pr === 70001,
    } as unknown as ConductorPorts;

    const d: ConductorDeps = {
      now: NOW,
      dir,
      runId: `sim-abcnl-${ctx.seed}`,
      policy,
      ports,
      cellBusy: loadCellBusyPolicy(),
    };

    await nodeRead(d);
    nodeRoute(d);
    await nodeWrite(d);
    nodeVerify(d);
    // Land GOAL-SIM-BETWEEN-PROOF after read/verify but before place (U1 queue hold check).
    land('supervisors', 'GOAL-SIM-BETWEEN-PROOF', 'green');
    nodePlace(d);

    const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as TickEventRow);
    const skipped = Object.assign({}, ...rows.filter(r => r.kind === 'cell-busy-skip').map(r => r.skipped ?? {})) as Record<string, string>;
    const dropped = Object.assign({}, ...rows.filter(r => r.kind === 'cell-busy-skip').map(r => r.dropped ?? {})) as Record<string, string>;
    const ledgerGoals = Object.keys(readLedger(d).goals).sort();

    return { root, launched, skipped, dropped, boardSetCalls, ledgerGoals };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ALREADY-BUILT-CELL-NOT-LAUNCHED',
    title: 'A cell with a landed PR and green GOAL-<cell>-PROOF on main is not launched again and awaits adjudication',
    async run(ctx) {
      ctx.recorder.step('midway-failure-cleanup');
      let probeError: unknown = null;
      try {
        await runCycle(ctx, 'probe', true);
      } catch (error) {
        probeError = error;
      }
      ok(probeError instanceof Error && probeError.message === 'simulated mid-way failure', 'expected mid-way failure probe');

      ctx.recorder.step('real-conductor-tick');
      const out = await runCycle(ctx, 'main', false);
      ok(!existsSync(out.root), 'universe temp root must be cleaned up after cycle');

      // C1 + U1: SIM-RENAMED (held at read) and SIM-BETWEEN (held at place) are NOT launched, NOT closed, and await adjudication on GOAL-<cell>-PROOF.
      deepStrictEqual(out.skipped, {
        'SIM-RENAMED': 'already on main, check it: run supervisors/GOAL-SIM-RENAMED-PROOF and close the cell with its result',
      });
      deepStrictEqual(out.dropped, {
        'SIM-BETWEEN': 'already on main, check it: run supervisors/GOAL-SIM-BETWEEN-PROOF and close the cell with its result',
      });
      deepStrictEqual(out.boardSetCalls, 0);
      ok(!out.launched.includes('SIM-RENAMED'), 'landed PR + green GOAL-<cell>-PROOF must not launch');
      ok(!out.launched.includes('SIM-BETWEEN'), 'landed PR + green GOAL-<cell>-PROOF landed before place must not launch');

      // E1: no PR, unmerged PR only, landed PR with no proof scene, and landed PR with red proof scene must all enter the fleet launch queue.
      deepStrictEqual(out.launched.slice().sort(), ['SIM-LANDED-NO-SCENE', 'SIM-NO-PR', 'SIM-OPEN-ONLY', 'SIM-RED']);
      deepStrictEqual(out.ledgerGoals, ['SIM-LANDED-NO-SCENE', 'SIM-NO-PR', 'SIM-OPEN-ONLY', 'SIM-RED']);

      ctx.recorder.event('simkit.metric', {
        tasks: 6,
        completed: 6,
        hints: 0,
        calls: 1,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];
