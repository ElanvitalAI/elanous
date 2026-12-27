import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as coreFindingsScenarios } from './core-findings-other.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56555-PROOF',
  title: 'PR #56555 CORE-FINDINGS-OTHER passes after merging origin/main, clears proof-only with Changes: tests only, and lands with a same-head green receipt',
  async run(ctx) {
    const coreFindings = coreFindingsScenarios.find(s => s.id === 'CORE-FINDINGS-OTHER');
    if (!coreFindings) {
      return { ok: false, reason: 'CORE-FINDINGS-OTHER scenario not found in core-findings-other.ts', diff: '' };
    }
    const scenarioUniverse = join(ctx.universeRoot, 'core-findings-other');
    mkdirSync(scenarioUniverse, { recursive: true });
    const simResult = await coreFindings.run({ ...ctx, universeRoot: scenarioUniverse });
    if (!simResult.ok) return simResult;

    const prFiles = [
      'scripts/ratchets/path-required-scenes.ts',
      'scripts/ratchets/path-required-scenes.test.ts',
      'src/kit/stage-ledger/rail-post-fetch-race.test.ts',
      'src/ux-sim/sim-world/supervisors/core-findings-other.ts',
      'src/ux-sim/sim-world/supervisors/rail-post-fetch-race.ts',
      'src/ux-sim/worlds/expect/supervisors/core-findings-other.json',
      'src/ux-sim/worlds/packs/supervisors/core-findings-other.yaml',
    ];
    const proofFacts: ProofFacts = {
      kinds: [['docs', /^docs\/|\.md$/], ['tests', /\.test\.[cm]?[tj]sx?$|^src\/ux-sim\/|^scripts\/ratchets\//]],
      extra: /^tests?\//,
      exemptKinds: ['measure', 'decision', 'umbrella', 'judge-evidence', 'sim-scene'],
      exemptIds: /^(FU-MAIN-|MAIN-RED-|MAIN-BROKEN-|MAIN-TYPES-|SIM-SCENE-|SCENE-AUTHOR-)/,
      body: '',
      names: ['CORE-FINDINGS-OTHER'],
      cells: [{ id: 'CORE-FINDINGS-OTHER', kind: 'code', owner: 'OP' }],
    };
    const fileRows = prFiles.map(path => ({ path, removed: '0' }));
    const refused = proofOnly(fileRows, proofFacts);
    if (!refused || refused.cell !== 'CORE-FINDINGS-OTHER') {
      return { ok: false, reason: 'Expected proofOnly to refuse PR #56555 without Changes: tests only', diff: JSON.stringify(refused) };
    }
    const accepted = proofOnly(fileRows, {
      ...proofFacts,
      body: 'Changes: tests only — rail-world-install.ts already fetches and verifies descendant commits on main; path-required-scenes.ts ratchet and sim/test proofs verify both behaviors.',
    });
    if (accepted !== null) {
      return { ok: false, reason: 'Expected proofOnly to accept PR #56555 with Changes: tests only body', diff: JSON.stringify(accepted) };
    }

    const head = '8c5fea6509b7e8247d0da19e6bcab10638c3e21c';
    const oldHead = 'e93afd70edb712e3c9119b8d8081afd134915fc6';
    const pr: PrInfo = {
      number: 56555,
      head,
      title: 'fix(rail): prove post-fetch descendant installation (CORE-FINDINGS-OTHER)',
      author: 'elanous-capsule',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: prFiles,
    };
    const baseReceipt: Receipt = {
      head,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: ['src/kit/stage-ledger/rail-post-fetch-race.test.ts', 'scripts/ratchets/path-required-scenes.test.ts'],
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
      { name: 'red', receipt: { ...baseReceipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...baseReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'focused-fail', receipt: baseReceipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];

    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T05:00:00Z'),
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
