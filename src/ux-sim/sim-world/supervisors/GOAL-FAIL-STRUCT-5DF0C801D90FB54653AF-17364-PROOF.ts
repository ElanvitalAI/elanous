import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-5DF0C801D90FB54653AF-17364-PROOF', title: 'A running check rider opens no repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const start = Date.UTC(2026, 11, 23, 12), store = liveDeskStore(root), kinds = loadJobKinds();
      const params = { merged: 'true', on_main: 'b'.repeat(40) };
      const leader = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { ...params, pr: '20', head: 'a'.repeat(40) } }, start).job;
      const rider = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { ...params, pr: '21', head: 'c'.repeat(40) } }, start).job;
      store.write({ ...leader, status: 'running', host: 'minim5', startedAt: new Date(start).toISOString(), remoteRun: { id: 'active', delta: null }, riders: [{ key: rider.key, pr: '21', head: rider.params.head! }] });
      const launched: string[] = [];
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), boundary: { room: () => [{ host: 'spot1', free: 2 }], laneCap: () => null, launch: j => { launched.push(j.key); return 42; } } });
      // source: #63689 — repeated ticks beyond the repair escalation window.
      const times = [20, 80];
      const observed = [];
      for (const minutes of times) observed.push((await tick({ stateRoot: root, nowMs: start + minutes * 60_000 })).summary as any);
      const recorded = failures(root);
      const evidence = { held: observed.map(x => x.verdict.row.held), steps: observed.map(x => x.verdict.steps), launched, status: store.read(rider.key)?.status, failures: recorded.map(f => f.ref) };
      ctx.recorder.event('verdict.rider', evidence);
      if (observed.some(x => x.verdict.row.held?.['travels with a running check'] !== 1 || x.verdict.steps.some((s: { code: string }) => s.code === 'travels with a running check')) || launched.includes(rider.key) || store.read(rider.key)?.status !== 'queued' || recorded.some(f => f.ref === 'gate-verdict:travels with a running check'))
        return { ok: false, reason: 'running rider was dispatched or produced a repair', diff: JSON.stringify(evidence) };
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];
