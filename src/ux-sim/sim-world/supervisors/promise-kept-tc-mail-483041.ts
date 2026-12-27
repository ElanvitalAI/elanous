import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { lookupSimWorldExpectation } from '../expect.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';

const hand = 'src/ux-sim/sim-world/hands/GOAL-HQ-LEASE-ASK-OSLOCK-PROOF.sim.test.ts';
const expectedModule = 'src/ux-sim/sim-world/hands/GOAL-HQ-LEASE-ASK-OSLOCK-PROOF.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-TC-MAIL-483041',
    title: 'TC-MAIL-483041 promised hand cell, registration, expect row, and E4 recovery hold',
    async run(ctx) {
      // C1 + U1: hand test exists, hands pack loads without throwing, and scene + expect row are registered.
      const pack = loadSimWorldPack('hands', DEFAULT_SIM_WORLD_PACK_ROOT);
      const packRow = pack.scenarios.find((s) => s.id === 'GOAL-HQ-LEASE-ASK-OSLOCK-PROOF');
      const expectTable = readSimWorldExpectTable(
        join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect', 'hands', 'goal-hq-lease-ask-oslock-proof.json'),
      );
      const expected = lookupSimWorldExpectation(expectTable, 'hands', 'GOAL-HQ-LEASE-ASK-OSLOCK-PROOF', ctx.engine);
      if (
        !existsSync(join(repo, hand)) ||
        !packRow ||
        packRow.module !== expectedModule ||
        !simWorldScenes('hands')?.has('GOAL-HQ-LEASE-ASK-OSLOCK-PROOF') ||
        sceneModule('hands', 'GOAL-HQ-LEASE-ASK-OSLOCK-PROOF') !== expectedModule ||
        expected?.entry.expect !== 'green'
      ) {
        return simWorldFailure('OSLOCK proof test, pack registration, or green expect row missing', JSON.stringify({ packRow, expected }));
      }
      ctx.recorder.event('promise-kept-tc-mail-483041.registered', { id: packRow.id, expect: expected.entry.expect });

      // C1 + E1: the promised hand cell test runs green through bun test.
      const test = Bun.spawn([process.execPath, 'test', hand], {
        cwd: repo,
        env: { ...process.env, TMPDIR: ctx.universeRoot },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exit, stdout, stderr] = await Promise.all([
        test.exited,
        new Response(test.stdout).text(),
        new Response(test.stderr).text(),
      ]);
      if (exit !== 0 || !/\b1 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr)) {
        return simWorldFailure('OSLOCK proof test failed', `${stdout}\n${stderr}`);
      }

      // E1: working board hand cell lookup discovers HQ-LEASE-ASK-OSLOCK and its evidence command.
      const previous = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      try {
        setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
        addItem('0.4.27', {
          id: 'HQ-LEASE-ASK-OSLOCK',
          title: 'OSLOCK proof',
          owner: 'TC-1',
          doneCriterion: `Proof: bun test ${hand}`,
        });
        const row = listChecklist('0.4.27').items.find((item) => item.id === 'HQ-LEASE-ASK-OSLOCK');
        const lookup = workingBoardHandCellLookups({
          readVersion: () => '0.4.27',
          list: (version) => listChecklist(version).items,
        });
        if (!row || lookup.cellOwnerOf('HQ-LEASE-ASK-OSLOCK') !== 'TC-1' || evidenceCommandOf(row) !== `bun test ${hand}`) {
          return simWorldFailure('hand board cannot discover OSLOCK proof', JSON.stringify(row));
        }
      } finally {
        resetElanousConfigDir();
        if (previous) setElanousConfigDir(previous, source);
      }

      // C1: E4 skips missing scene, requests supply once, and resumes when the head changes or scene appears.
      const e4Root = join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`);
      mkdirSync(join(e4Root, 'src/ux-sim/sim-world/hands'), { recursive: true });
      const result = await exercise(e4Root, ctx.seed, {
        cell: 'HQ-LEASE-ASK-OSLOCK',
        head: 'd9e39883d9105659be39532b2f0ba8bafd50be05',
        path: hand,
      });
      ctx.recorder.event('promise-kept-tc-mail-483041.e4', result);
      const f = result.first;
      if (
        f.runs !== 1 ||
        f.breakerOpen ||
        f.supply !== 1 ||
        f.receipts !== 1 ||
        f.verdict !== 'scene-missing' ||
        f.counted !== 0 ||
        f.signs !== 0 ||
        result.newHead !== 'scene-missing' ||
        result.supplied !== 'door-failed' ||
        result.supply !== 2
      ) {
        return simWorldFailure('E4 did not resume correctly', JSON.stringify(result));
      }

      return { ok: true };
    },
  },
];
