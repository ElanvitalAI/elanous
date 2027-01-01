import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, pregateTscRoom } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-PREGATE-WAITS-FOR-TSC-MEM',
  title: 'Pregate skips primary until TSC memory recovers',
  async run(ctx) {
    const now = Date.now();
    const store = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'desk-')), () => now);
    const kinds = loadJobKinds();
    const room = [{ host: 'primary', free: 8 }, { host: 'peer', free: 4 }];
    const launched: string[] = [];
    const tick = (primary: number, peer: number) => {
      const facts = new Map(room.map(({ host }) => [host, {
        host, loadAt: new Date(now).toISOString(), memAvailGb: host === 'primary' ? primary : peer,
        guardian: { capacity: { memGb: 64 } },
      }]));
      dispatchOnce(store, kinds, {
        nowMs: now, runnerHost: 'desk', alive: () => true, kill: () => {},
        registryHosts: () => new Set(facts.keys()),
        room: () => pregateTscRoom(room, facts, now, store),
        launch: job => { launched.push(job.host!); return process.pid; },
      });
      ctx.recorder.event('dispatch', { primary, peer, launched: [...launched] });
    };
    const jobs = ['1', '2'].map(pr => submit(store, kinds, {
      kind: 'pregate-light', by: ctx.scenarioId, params: { pr, head: 'a'.repeat(40) },
    }, now).job);

    // tsc-radius-slots.yaml reserves 16 GB and budgets 6 GB per affected check.
    tick(21, 22);
    if (launched.join() !== 'peer') return simWorldFailure(`Expected only peer to launch, got [${launched}]`);
    tick(21, 21);
    tick(21, 21);
    const states = jobs.map(job => store.read(job.key)?.status).sort();
    if (launched.join() !== 'peer' || states.join() !== 'queued,running') {
      return simWorldFailure(`Expected one job to wait under memory pressure, got [${states}] on [${launched}]`);
    }
    tick(22, 21);
    if (launched.join() !== 'peer,primary') return simWorldFailure(`Expected primary to resume at 22 GB, got [${launched}]`);
    return { ok: true };
  },
}];
