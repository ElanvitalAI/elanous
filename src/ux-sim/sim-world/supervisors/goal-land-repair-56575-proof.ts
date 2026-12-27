import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { publicExportChangedFiles } from '../../../../scripts/ci-public-export-leak-gate.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 56575;
const OLD_HEAD = 'c5473410296f3c21b86a976b230e7966f47d16bb';
const REPAIRED_HEAD = '56575deadbeef'.padEnd(40, 'a');
const CELL = 'CLEAR-SUITE-7BA922FA2DE8';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56575-PROOF',
    title: 'PR #56575 fixes publicExportChangedFiles non-git handling, keeps cli-maturity merge, and clears train proof-only gate',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const facts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
      };
      const oldPrFiles = [
        { path: 'evidence/recovery/clear-suite-7ba922fa2de8-verification.md', removed: '0' },
        { path: 'scripts/public-export-identifier-gate.test.ts', removed: '0' },
        { path: 'src/harness/harness-cli-sink.test.ts', removed: '2' },
        { path: 'src/maturity/cli-maturity.test.ts', removed: '3' },
        { path: 'src/ux-sim/sim-world/supervisors/goal-clear-suite-7ba922fa2de8-proof.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/goal-clear-suite-7ba922fa2de8-proof.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/goal-clear-suite-7ba922fa2de8-proof.yaml', removed: '0' },
      ];
      const repairedPrFiles = [
        ...oldPrFiles,
        { path: 'scripts/ci-public-export-leak-gate.ts', removed: '5' },
        { path: 'scripts/ci-public-export-leak-gate.test.ts', removed: '0' },
      ];

      // C1: Old proof-only PR #56575 file set is refused; repaired file set with scripts/ci-public-export-leak-gate.ts passes without changing the PR body.
      const refused = proofOnly(oldPrFiles, facts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'PR #56575 without product repair must be refused by proofOnly');
      }
      const cleared = proofOnly(repairedPrFiles, facts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'PR #56575 with scripts/ci-public-export-leak-gate.ts product repair must pass proofOnly');
      }

      // Exercise the real product fix: publicExportChangedFiles handles a non-git fixture and still fails closed on a broken .git.
      const nonGit = join(ctx.universeRoot, 'non-git-export');
      mkdirSync(join(nonGit, 'release'), { recursive: true });
      writeFileSync(join(nonGit, 'release/public-export.yaml'), 'include: ["src/**"]\nexclude: ["src/private/**"]\nreplace: {}\n');
      const selected = publicExportChangedFiles(['src/kit/defaults.ts', 'src/private/hosts.ts'], nonGit);
      if (selected.length !== 1 || selected[0] !== 'src/kit/defaults.ts') {
        return simWorldFailure(JSON.stringify(selected), 'publicExportChangedFiles must filter manifest files in a non-git directory');
      }
      writeFileSync(join(nonGit, '.git'), 'gitdir: /nonexistent-elanous-gitdir\n');
      let brokenThrew = false;
      try { publicExportChangedFiles(['src/kit/defaults.ts'], nonGit); } catch { brokenThrew = true; }
      if (!brokenThrew) {
        return simWorldFailure('broken-git-did-not-throw', 'publicExportChangedFiles must fail closed when .git is corrupt');
      }

      // E1: Merged cli-maturity.test.ts has no conflict markers and preserves both main's tempBase and PR's ops-root guard.
      const maturityTest = readFileSync(join(REPO, 'src/maturity/cli-maturity.test.ts'), 'utf8');
      if (/^(?:<<<<<<<|=======|>>>>>>>)/m.test(maturityTest)) {
        return simWorldFailure('conflict-markers-present', 'src/maturity/cli-maturity.test.ts must not contain conflict markers');
      }
      const isInsideOpsRootImports = maturityTest.match(/^\s*import\s+\{[^}]*\bisInsideOpsRoot\b[^}]*\}\s+from\s+['"][^'"]+['"];?\s*$/gm) ?? [];
      if (isInsideOpsRootImports.length !== 1) {
        return simWorldFailure(`duplicate-isInsideOpsRoot-import:${isInsideOpsRootImports.length}`, 'src/maturity/cli-maturity.test.ts must import isInsideOpsRoot exactly once');
      }
      if (!maturityTest.includes('tempBase') || !maturityTest.includes('No isolated temporary directory available') || !maturityTest.includes("ELANOUS_STATE_DIR_SOURCE: 'test'")) {
        return simWorldFailure('missing-merged-behaviors', 'src/maturity/cli-maturity.test.ts must keep both main and PR #56575 behaviors');
      }

      // U1: landOwned refuses the old unannotated head and lands the repaired head with a green same-head receipt.
      let landCalls = 0;
      const events: Record<string, unknown>[] = [];
      const oldLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => refused,
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: OLD_HEAD } as never,
        { checks: 'fast', head: OLD_HEAD } as never,
      );
      const newLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => cleared,
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only head and land repaired head once');
      }

      ctx.recorder.event('land-repair-56575', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
      });
      return { ok: true };
    },
  },
];
