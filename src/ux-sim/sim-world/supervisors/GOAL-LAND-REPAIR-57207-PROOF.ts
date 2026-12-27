// GOAL-LAND-REPAIR-57207-PROOF — PR #57207 promotes land_refusal_top1_cleared_1h to primary tier in
// graphs/loop-agents/train-manager/agent.yaml, keeps supervisors/LAND-KPI-TARGET-FROM-TARGETS green,
// and clears the landing train's proof-only gate without editing the PR body.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { LandWorld } from '../../land-graph-world.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const WORLDS = resolve(import.meta.dir, '../../worlds');
const PR = 57207;
const OLD_HEAD = 'a303106fd1be83debe5d2976a4b6fb2475eef406';
const REPAIRED_HEAD = '57207deadbeef'.padEnd(40, 'c');
const CELL = 'SCENE-WRITE-LAND-KPI-TARGET-FROM-TARGETS';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-57207-PROOF',
    title: 'PR #57207 promotes land_refusal_top1_cleared_1h to primary tier, keeps LAND-KPI-TARGET-FROM-TARGETS green, and clears proof-only',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const baseFacts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
      };
      const oldTestOnlyFiles = [
        { path: 'src/ux-sim/sim-world/supervisors/land-kpi-target-from-targets.ts', removed: '3' },
        { path: 'src/ux-sim/worlds/expect/supervisors/land-kpi-target-from-targets.json', removed: '3' },
      ];
      const repairedFiles = [
        ...oldTestOnlyFiles,
        { path: 'graphs/loop-agents/train-manager/agent.yaml', removed: '1' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-57207-PROOF.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-57207-PROOF.test.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-57207-proof.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-57207-proof.yaml', removed: '0' },
      ];

      // C1: old test-only PR without «Changes: tests only — <why>» is refused; adding the product policy fix clears proofOnly.
      const refused = proofOnly(oldTestOnlyFiles, baseFacts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'proof-only PR without product line must be refused');
      }
      const cleared = proofOnly(repairedFiles, baseFacts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'repaired PR #57207 with train-manager/agent.yaml must pass proofOnly without body edit');
      }

      // Verify on-disk train-manager/agent.yaml has land_refusal_top1_cleared_1h at tier: primary and lints cleanly.
      const tmPath = join(REPO, 'graphs', 'loop-agents', 'train-manager');
      const tmYaml = parse(readFileSync(join(tmPath, 'agent.yaml'), 'utf8')) as {
        kpis?: Array<{ name?: string; tier?: string }>;
      };
      const refusalKpi = tmYaml.kpis?.find((k) => k.name === 'land_refusal_top1_cleared_1h');
      if (refusalKpi?.tier !== 'primary') {
        return simWorldFailure(JSON.stringify(refusalKpi), 'train-manager/agent.yaml land_refusal_top1_cleared_1h must be tier: primary');
      }
      const tmLint = lintAgentDir(tmPath, { triggersDir: join(REPO, 'graphs', 'triggers'), overlayPath: false });
      if (!tmLint.ok || tmLint.errors.length > 0) {
        return simWorldFailure(JSON.stringify(tmLint.errors), 'train-manager/agent.yaml must lint cleanly');
      }

      // E1: the merged head still passes supervisors/LAND-KPI-TARGET-FROM-TARGETS.
      const proofRun = await runSimWorldPackInProcess({
        world: 'supervisors',
        seed: ctx.seed,
        engine: 'legacy',
        only: 'LAND-KPI-TARGET-FROM-TARGETS',
        runDir: join(ctx.universeRoot, 'proof-run'),
        packRoot: WORLDS,
        expectFile: join(WORLDS, 'sim-world-expect.json'),
        expectBaseFile: null,
      });
      if (proofRun.rows.length !== 1 || proofRun.rows[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(proofRun.rows), 'supervisors/LAND-KPI-TARGET-FROM-TARGETS must pass on merged head');
      }

      // U1: landOwned refuses the old proof-only head and lands the repaired head once with a green same-head receipt.
      let landCalls = 0;
      const events: Record<string, unknown>[] = [];
      const oldLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(oldTestOnlyFiles, baseFacts),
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
          proofOnly: () => proofOnly(repairedFiles, baseFacts),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only PR and land repaired PR once');
      }

      const world = new LandWorld(ctx.seed);
      try {
        const pr = world.add({
          number: PR,
          head: REPAIRED_HEAD,
          receiptHead: OLD_HEAD,
          files: repairedFiles.map((f) => f.path),
        });
        await world.tick();
        if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
          return simWorldFailure(JSON.stringify(world.ledger()), 'stale receipt head must be refused');
        }
        pr.receiptHead = pr.head;
        await world.tick();
        await world.tick();
        if (world.merges.get(pr.number) !== 1 || world.violations.length) {
          return simWorldFailure(JSON.stringify(world.ledger()), 'same-head green receipt must land once with zero violations');
        }
      } finally {
        world.dispose();
      }

      ctx.recorder.event('land-repair-57207', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
        proofVerdict: proofRun.rows[0]?.verdict,
        refusalTier: refusalKpi.tier,
      });
      return { ok: true, summary: 'PR #57207 promotes land_refusal_top1_cleared_1h to primary tier, keeps LAND-KPI-TARGET-FROM-TARGETS green, and clears proof-only gate' };
    },
  },
];
