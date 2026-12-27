import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios as spot } from './goal-spot-stuck-commit-unknown-dd0e44-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56649-PROOF',
  title: 'The proof-only repair requires a current green receipt',
  async run(ctx) {
    const spotResult = await spot[0]!.run(ctx);
    if (!spotResult.ok) return spotResult;
    const cell = 'SPOT-STUCK-COMMIT-UNKNOWN-DD0E44';
    const body = 'Changes: tests only — origin/main already contains FIRST-WORK-ANY-HEAD (#54613); this PR adds the same-scene red-without/green-with proof and land-repair verification.';
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    const facts: ProofFacts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, body: `칸: ${cell}`, names: [cell], cells: [{ id: cell, kind: 'code', owner: 'OP' }] };
    const files = [{ path: 'src/ux-sim/sim-world/supervisors/goal-spot-stuck-commit-unknown-dd0e44-proof.ts', removed: '0' }];
    const refused = proofOnly(files, facts);
    const admitted = proofOnly(files, { ...facts, body });
    const pr: PrInfo = { number: 56649, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: cell, body, author: 'fixture', files: files.map(f => f.path) };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: pr.head, host: 'fixture', focused: ['proof.sim.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    for (const [name, receipt] of [ ['missing', null], ['stale', { ...green, head: 'a'.repeat(40) }], ['red', { ...green, focusedExit: 1 }], ['conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }], ['green', green] ] as Array<[string, Receipt | null]>) {
      const stateRoot = join(ctx.universeRoot, `land-${name}`);
      mkdirSync(stateRoot, { recursive: true });
      const tick = await tickLand({ stateRoot, now: () => new Date('2026-12-26T04:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
        focused: r => r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }, security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; }, post: () => {}, record: () => {} });
      if (tick.error) return { ok: false, diff: String(tick.error) };
    }
    ctx.recorder.event('land.repair.56649', { refused, admitted, attempts });
    return refused?.cell === cell && admitted === null && attempts.join(',') === 'green'
      ? { ok: true } : { ok: false, diff: JSON.stringify({ refused, admitted, attempts }) };
  },
}];
