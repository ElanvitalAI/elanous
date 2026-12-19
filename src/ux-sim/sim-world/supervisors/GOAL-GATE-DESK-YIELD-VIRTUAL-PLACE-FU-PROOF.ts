import { join } from 'node:path';
import { dispatchClaim, dispatchOnce, fileDeskStore, submit, type DeskDeps } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-DESK-YIELD-VIRTUAL-PLACE-FU-PROOF',
  title: 'An offload claim respects pregate yield and virtual requester shares',
  async run(ctx) {
    const kinds = loadJobKinds();
    const gate = kinds.kinds.get('pregate-light')!;
    const supply = 'land-graph-rehome';
    const host = ctx.engine;
    const now = Date.now();
    for (const mode of ['running', 'virtual'] as const) {
      const store = fileDeskStore(join(ctx.universeRoot, ctx.engine, mode), () => now);
      const deps: DeskDeps = {
        nowMs: now, runnerHost: host, alive: () => true, kill: () => {}, launch: () => process.pid,
        room: () => [{ host, free: gate.slots * (mode === 'running' ? 3 : 2) }],
      };
      const ask = (by: string, pr: number) => submit(store, kinds, {
        kind: gate.id, by, params: { pr: String(pr), head: 'a'.repeat(40) },
      }, now - (4 - pr)).job;
      const first = ask(supply, 1);
      if (mode === 'running' && dispatchOnce(store, kinds, deps).launched[0]?.key !== first.key)
        return simWorldFailure('initial pregate did not start');
      const second = ask(supply, 2);
      const peer = ask('author', 3);
      const claim = submit(store, kinds, { kind: 'offload-run', by: 'caller',
        params: { snapshot: 'b'.repeat(40), cmd: '["bun","test"]', cwd: '.', nonce: String(ctx.seed) },
      }, now).job;
      const report = dispatchClaim(store, kinds, deps, claim.key);
      const yielded = report.yielded?.[`${gate.id}:${supply}`] ?? 0;
      const queued = [second, peer, claim].every(j => store.read(j.key)?.status === 'queued');
      const observed = { mode, launched: report.launched.map(j => j.kind), yielded, queued };
      ctx.recorder.event('desk.claim', observed);
      // With one running, both waiters fit. With two slots total, the peer displaces the second supply job.
      if (report.launched.length || !queued || yielded !== (mode === 'running' ? 0 : 1))
        return simWorldFailure(JSON.stringify(observed), 'pregate share or claim reservation');
    }
    return { ok: true };
  },
}];
