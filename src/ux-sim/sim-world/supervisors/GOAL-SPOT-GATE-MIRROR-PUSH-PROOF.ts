// GOAL-SPOT-GATE-MIRROR-PUSH-PROOF — the contract scene for SPOT-GATE-MIRROR-PUSH.
// The judge looks up supervisors/GOAL-SPOT-GATE-MIRROR-PUSH-PROOF. The proof is the same real path as the
// ops scene (real gate_mirror probe, real readiness admission, real git push), registered under this id.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { gateMirrorScene } from '../ops/spot-gate-mirror-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GATE_LANES = ['pregate', 'full-gate', 'tsc'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SPOT-GATE-MIRROR-PUSH-PROOF',
    title: 'role:gate/test readiness requires the gate mirror; hosts without it get no gate/shard work',
    async run(ctx) {
      const r = await gateMirrorScene(mkdtempSync(join(ctx.universeRoot, 'gate-mirror-proof-')));
      ctx.recorder.event('gate.mirror.proof', r);
      const [none, empty, seeded] = r.hosts;
      const gateMirrorLine = readFileSync(readinessContractPath(), 'utf8').split('\n').find(line => line.trimStart().startsWith('gate_mirror:')) ?? '';
      const want: [string, boolean][] = [
        [`gate_mirror exposes the seeding remedy: ${gateMirrorLine}`, gateMirrorLine.includes('Send HQ main and restore receive permissions') && gateMirrorLine.includes('owner: HEAL')],
        [`B-SHARD requires gate_mirror: ${r.bundleShard.join(',')}`, r.bundleShard.includes('gate_mirror')],
        [`B-PREGATE requires gate_mirror: ${r.bundleGate.join(',')}`, r.bundleGate.includes('gate_mirror')],
        [`no mirror: probe fails and every gate lane is held: ${none!.probe}`, none!.probe === false && GATE_LANES.every(l => !!none!.lanes[l]?.includes('gate_mirror'))],
        [`no mirror: desk push rc=128: ${none!.push}`, none!.push === 128],
        [`empty mirror: probe fails and every gate lane is held: ${empty!.probe}`, empty!.probe === false && GATE_LANES.every(l => !!empty!.lanes[l]?.includes('gate_mirror'))],
        [`seed main → probe ok and every gate lane admitted: ${r.seededProbe}`, r.seededProbe === true && GATE_LANES.every(l => r.afterSeed[l] === null)],
        [`seeded host: probe ok · push rc 0 · admitted: ${seeded!.probe} ${seeded!.push}`, seeded!.probe === true && seeded!.push === 0 && GATE_LANES.every(l => seeded!.lanes[l] === null)],
        [`hand-only host without a mirror stays in hand-placement: ${none!.lanes['hand-placement']}`, none!.lanes['hand-placement'] === null],
        [`gate/shard jobs only to the seeded host: ${JSON.stringify(r.dispatched)}`, GATE_LANES.every(l => JSON.stringify(r.dispatched[l]) === '["sim-seeded"]')],
        [`desk assignments only to the seeded host: ${JSON.stringify(r.deskAssignments)}`, JSON.stringify(r.deskAssignments) === '["sim-seeded"]'],
        [`shard execution only on the seeded host: ${JSON.stringify(r.shardHosts)}`, JSON.stringify(r.shardHosts) === '["sim-seeded"]'],
        [`mutant without gate_mirror admits the mirror-less host to tsc: ${r.mutantTsc}`, r.mutantTsc === null],
      ];
      const bad = want.filter(([, ok]) => !ok).map(([m]) => m);
      ctx.recorder.event('gate.mirror.proof.checks', { checks: want.map(([m, ok]) => ({ m, ok })) });
      return bad.length ? simWorldFailure(bad.join(' | '), 'GOAL-SPOT-GATE-MIRROR-PUSH-PROOF') : { ok: true };
    },
  },
];
