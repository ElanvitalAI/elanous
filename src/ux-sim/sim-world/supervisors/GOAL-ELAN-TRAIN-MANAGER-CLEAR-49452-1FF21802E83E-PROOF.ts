// GOAL-ELAN-TRAIN-MANAGER-CLEAR-49452-1FF21802E83E-PROOF — review must for PR #49452 (SPOT-GATE-MIRROR-PUSH):
// Verifies that the real gate/shard dispatch entry points (gatePlacement, dispatchOnce, runShard) assign work only to
// mirror-ready (seeded) hosts and never to mirror-less hosts, and that re-placement after a failed capsule is pinned.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { gateMirrorScene } from '../ops/spot-gate-mirror-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GATE_LANES = ['pregate', 'full-gate', 'tsc'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function checkScene(r: Awaited<ReturnType<typeof gateMirrorScene>>): string[] {
  const [none, empty, seeded] = r.hosts;
  const checks: [string, boolean][] = [
    [`B-SHARD requires gate_mirror: ${r.bundleShard.join(',')}`, r.bundleShard.includes('gate_mirror')],
    [`B-PREGATE requires gate_mirror: ${r.bundleGate.join(',')}`, r.bundleGate.includes('gate_mirror')],
    [`no mirror: probe fails and every gate lane is held: ${none!.probe}`, none!.probe === false && GATE_LANES.every(l => !!none!.lanes[l]?.includes('gate_mirror'))],
    [`no mirror: desk push rc=128: ${none!.push}`, none!.push === 128],
    [`empty mirror: probe fails and every gate lane is held: ${empty!.probe}`, empty!.probe === false && GATE_LANES.every(l => !!empty!.lanes[l]?.includes('gate_mirror'))],
    [`seed main → probe ok and every gate lane admitted: ${r.seededProbe}`, r.seededProbe === true && GATE_LANES.every(l => r.afterSeed[l] === null)],
    [`seeded host: probe ok · push rc 0 · admitted: ${seeded!.probe} ${seeded!.push}`, seeded!.probe === true && seeded!.push === 0 && GATE_LANES.every(l => seeded!.lanes[l] === null)],
    [`hand-only host without a mirror stays in hand-placement: ${none!.lanes['hand-placement']}`, none!.lanes['hand-placement'] === null],
    [`desk dispatch (dispatchOnce) assigns only seeded host: ${JSON.stringify(r.deskAssignments)}`, same(r.deskAssignments, ['sim-seeded'])],
    [`shard dispatch (runShard) assigns only seeded host: ${JSON.stringify(r.shardHosts)} (${r.shardVerdict})`, same(r.shardHosts, ['sim-seeded']) && r.shardVerdict === 'green'],
    [`gatePlacement routes all gate lanes only to seeded host: ${JSON.stringify(r.dispatched)}`, GATE_LANES.every(l => same(r.dispatched[l], ['sim-seeded']))],
    [`mutant without gate_mirror admits mirror-less host to tsc: ${r.mutantTsc}`, r.mutantTsc === null],
  ];
  return checks.filter(([, ok]) => !ok).map(([msg]) => msg);
}

const pinnedShape = (r: Awaited<ReturnType<typeof gateMirrorScene>>) => ({
  deskAssignments: r.deskAssignments,
  shardHosts: r.shardHosts,
  shardVerdict: r.shardVerdict,
  dispatched: r.dispatched,
  seededProbe: r.seededProbe,
  afterSeed: r.afterSeed,
  hosts: r.hosts.map(h => ({ state: h.state, probe: h.probe, push: h.push, lanes: h.lanes })),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49452-1FF21802E83E-PROOF',
    title: 'Real gate and shard dispatch entry points route only to mirror-ready hosts and re-placement is pinned',
    async run(ctx) {
      const first = await gateMirrorScene(mkdtempSync(join(ctx.universeRoot, 'clear-49452-1-')));
      ctx.recorder.event('clear-49452.placement', { attempt: 1, ...pinnedShape(first) });
      const badFirst = checkScene(first);
      if (badFirst.length) return simWorldFailure(badFirst.join(' | '), 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49452-1FF21802E83E-PROOF (first)');

      // E1: placed again after the first capsule failed → identical pinned runtime assignment results.
      const second = await gateMirrorScene(mkdtempSync(join(ctx.universeRoot, 'clear-49452-2-')));
      ctx.recorder.event('clear-49452.placement', { attempt: 2, ...pinnedShape(second) });
      const badSecond = checkScene(second);
      if (badSecond.length) return simWorldFailure(badSecond.join(' | '), 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49452-1FF21802E83E-PROOF (second)');

      if (!same(pinnedShape(first), pinnedShape(second))) {
        return simWorldFailure('re-placement did not reproduce pinned assignment results', 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49452-1FF21802E83E-PROOF');
      }
      return { ok: true };
    },
  },
];
