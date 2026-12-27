// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findWaitLinesWithoutReason, scanTsWaitLinesWithoutReason } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as hqBuiltScreenScenarios } from './hq-takes-the-built-screen.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const RAIL_WORLD_INSTALL_REL = 'src/kit/stage-ledger/rail-world-install.ts';
const WAIT_LINE_NEEDLE = 'const timer = setTimeout(() => wake(null), left);';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56653-PROOF',
  title: 'PR #56653 wait-lines-reason fix + hq-takes-the-built-screen scenario pass and landing requires a same-head green receipt',
  async run(ctx) {
    // C1: verify the wait-lines-reason ratchet passes on the repaired wait line in rail-world-install.ts
    // and would fail if its reason comment were removed.
    const railSrc = readFileSync(join(REPO_ROOT, RAIL_WORLD_INSTALL_REL), 'utf8');
    const lines = railSrc.split('\n');
    const waitIdx = lines.findIndex(line => line.includes(WAIT_LINE_NEEDLE));
    if (waitIdx < 1) {
      return { ok: false, reason: 'wait-line-not-found', diff: RAIL_WORLD_INSTALL_REL };
    }
    const waitLineNum = waitIdx + 1;
    const diff = [
      `--- a/${RAIL_WORLD_INSTALL_REL}`,
      `+++ b/${RAIL_WORLD_INSTALL_REL}`,
      `@@ -${waitLineNum},0 +${waitLineNum},1 @@`,
      `+${lines[waitIdx]}`,
      '',
    ].join('\n');
    const offenders = findWaitLinesWithoutReason(diff, { cwd: REPO_ROOT });
    if (offenders.length > 0) {
      return { ok: false, reason: 'wait-line-still-unreasoned', diff: JSON.stringify(offenders) };
    }
    const withoutReason = lines.map((line, i) => (i === waitIdx - 1 ? '' : line)).join('\n');
    const unreasoned = scanTsWaitLinesWithoutReason(withoutReason, RAIL_WORLD_INSTALL_REL);
    if (!unreasoned.some(o => o.line === waitLineNum)) {
      return { ok: false, reason: 'wait-line-negative-control-failed', diff: JSON.stringify({ waitLineNum, unreasoned }) };
    }

    // C1: run PR #56653's own HQ-TAKES-THE-BUILT-SCREEN scenario.
    const hqScenario = hqBuiltScreenScenarios.find(s => s.id === 'HQ-TAKES-THE-BUILT-SCREEN');
    if (!hqScenario) {
      return { ok: false, reason: 'HQ-TAKES-THE-BUILT-SCREEN scenario not found', diff: '' };
    }
    const scenarioUniverse = join(ctx.universeRoot, 'hq-takes-the-built-screen');
    mkdirSync(scenarioUniverse, { recursive: true });
    const simResult = await hqScenario.run({ ...ctx, universeRoot: scenarioUniverse });
    if (!simResult.ok) return simResult;

    // E1 / U1: land tick admission on PR #56653's repaired head.
    const head = '5b957d6f8eabc1099bc53b109f5d610c91c7d4af';
    const oldHead = 'cbbfc3fc1dbeb894d2432df6eba7d606124170a6';
    const pr: PrInfo = {
      number: 56653,
      head,
      title: 'fleet: HQ-TAKES-THE-BUILT-SCREEN — implement board cell HQ-TAKES-THE-BUILT-SCREEN (0.4.28 · P0)',
      author: 'fixture',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: [
        'graphs/policies/ops-values/rail-install.yaml',
        'graphs/policies/rail-install.yaml',
        'src/cli/rail-ledger-cli.ts',
        'src/kit/stage-ledger/rail-desired.ts',
        RAIL_WORLD_INSTALL_REL,
        'src/ux-sim/sim-world/supervisors/hq-takes-the-built-screen.ts',
      ],
    };
    const baseReceipt: Receipt = {
      head,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: ['scripts/ratchets/wait-lines-reason.test.ts'],
    };

    const cases: ReadonlyArray<{
      name: string;
      receipt: Receipt | null;
      olderHead: string | null;
      fail: number;
      action: string;
      cls: string | undefined;
    }> = [
      { name: 'green', receipt: baseReceipt, olderHead: null, fail: 0, action: 'land', cls: undefined },
      { name: 'missing', receipt: null, olderHead: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, olderHead: oldHead, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', receipt: { ...baseReceipt, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...baseReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'focused-fail', receipt: baseReceipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];

    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T06:55:00Z'),
        stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live',
        dry: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === pr.number && row.receipt && row.receipt.head === wanted ? row.receipt : null),
        olderReceiptHead: () => row.olderHead,
        focused: () => ({ pass: 1, fail: row.fail }),
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {},
        record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.action !== row.action || decision?.cls !== row.cls) {
        return {
          ok: false,
          reason: 'Unexpected landing decision',
          diff: JSON.stringify({ case: row.name, decision, error: result.error }),
        };
      }
      ctx.recorder.event('land.repair.admission', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
