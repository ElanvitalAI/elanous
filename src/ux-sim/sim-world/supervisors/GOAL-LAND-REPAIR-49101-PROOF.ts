import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, pregateTscRoom } from '../../../kit/gate-desk/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49101-PROOF',
  title: 'Pregate TSC memory room handles mixed-case host facts and clears proof-only refusal',
  async run(ctx) {
    const now = Date.now();
    const store = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'desk-')), () => now);
    const kinds = loadJobKinds();
    const room = [{ host: 'Primary', free: 8 }, { host: 'peer', free: 4 }];
    const launched: string[] = [];

    const tick = (primaryGb: number, peerGb: number) => {
      // Mixed-case key in facts map: pregateTscRoom must still match host 'Primary'.
      const facts = new Map([
        ['Primary', { host: 'Primary', loadAt: new Date(now).toISOString(), memAvailGb: primaryGb, guardian: { capacity: { memGb: 64 } } }],
        ['peer', { host: 'peer', loadAt: new Date(now).toISOString(), memAvailGb: peerGb, guardian: { capacity: { memGb: 64 } } }],
      ]);
      dispatchOnce(store, kinds, {
        nowMs: now, runnerHost: 'desk', alive: () => true, kill: () => {},
        registryHosts: () => new Set(['Primary', 'peer']),
        room: () => pregateTscRoom(room, facts, now, store),
        launch: job => { launched.push(job.host!); return process.pid; },
      });
    };

    const jobs = ['1', '2'].map(pr => submit(store, kinds, {
      kind: 'pregate-light', by: ctx.scenarioId, params: { pr, head: '4'.repeat(40) },
    }, now).job);

    tick(21, 22);
    if (launched.join() !== 'peer') return simWorldFailure(`Expected only peer to launch when Primary has 21 GB, got [${launched}]`);
    tick(21, 21);
    const states = jobs.map(j => store.read(j.key)?.status).sort();
    if (launched.join() !== 'peer' || states.join() !== 'queued,running') {
      return simWorldFailure(`Expected second job to wait under memory pressure, got [${states}] on [${launched}]`);
    }
    tick(22, 21);
    if (launched.join() !== 'peer,Primary') return simWorldFailure(`Expected Primary to resume at 22 GB, got [${launched}]`);

    const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
    const proofFacts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: '칸: PREGATE-HOST-PICK-IGNORES-TSC-MEM',
      names: ['PREGATE-HOST-PICK-IGNORES-TSC-MEM'],
      cells: [{ id: 'PREGATE-HOST-PICK-IGNORES-TSC-MEM', kind: 'code', owner: 'OP' }],
    };
    const sceneOnly = [{ path: 'src/ux-sim/sim-world/guardian/pregate-host-pick-ignores-tsc-mem.ts', removed: '0' }];
    assert.equal(proofOnly(sceneOnly, proofFacts)?.cell, 'PREGATE-HOST-PICK-IGNORES-TSC-MEM');
    assert.equal(proofOnly([...sceneOnly, { path: 'src/kit/gate-desk/live.ts', removed: '0' }], proofFacts), null);

    ctx.recorder.event('pregate.repair.49101', { launched });
    return { ok: true };
  },
}];
