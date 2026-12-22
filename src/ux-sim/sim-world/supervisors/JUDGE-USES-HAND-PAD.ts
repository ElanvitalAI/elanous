// JUDGE-USES-HAND-PAD · test universe, synthetic hosts only: the real host ledger and the real desk pass.
// S: 12-22 the fixed gate machine was overloaded, so 7 of 11 desk passes launched no proof, while an idle hand machine was refused
// as «outside fixed fallback». The judge fleet offers hand machines; placement counted every proof against the one fixed gate.
// Q: does a proof take the one fixed pad when the gate is busy, never a second pad, and never a busy or unfit one?
import assert from 'node:assert/strict';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Host = { name: string; role: 'gate' | 'hand'; load: number; userns?: boolean; also?: 'hand' };
const IDLE = 1, BUSY = 31;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-USES-HAND-PAD',
  title: 'A proof runs on the one idle fixed hand machine when the fixed gate is busy, and never on a second one',
  async run(ctx) {
    const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_PHASE_OFF'];
    const before = keys.map((k) => [k, process.env[k]] as const);
    const pass = (label: string, hosts: readonly Host[], jobs = 3): string[] => {
      const root = join(ctx.universeRoot, `${label}-${ctx.seed}`), ledger = resourceLedgerPath(root);
      Object.assign(process.env, { RESOURCE_FACTS_LEDGER: ledger, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' });
      const now = Date.now(), at = new Date(now).toISOString();
      recordWorldEvents(hosts.map(({ name: host, role, load, userns, also }) => ({ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: 'vm:' + host, host, mode: 'owner', kind: 'vm', registered: true,
        meta: { paid: true, paidApproved: true, ncpu: 32, load1: load, loadAt: at, memAvailGb: 128, diskFreeMb: 500_000, factsAt: at, registryHealth: 'ready', health: 'healthy', registryState: 'active',
          preemptible: false, tags: ['billing:on-demand', `role:${role}`, ...(also ? [`role:${also}`] : []), ...(userns === false ? [] : ['capability:userns'])] } } })) as Parameters<typeof recordWorldEvents>[0], ledger);
      liveWriteRows(hosts.map(({ name: host, userns }) => ({ host, row: { at, verdict: 'ready', failed: [], passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'eln_version', 'work_tree',
        'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gh', 'codex', 'gh_auth', ...(userns === false ? [] : ['userns']), 'brain_login', 'gate_runtime', 'gate_role', 'gate_mirror'] } })) as Parameters<typeof liveWriteRows>[0], ledger, new Date(now));
      resetResourceFactsCache();
      const store = liveDeskStore(root), kinds = loadJobKinds();
      for (let i = 0; i < jobs; i++) submit(store, kinds, { by: 'JUDGE-BUTLER', kind: 'e4-evidence', params: { cell: `CELL-${i}`, version: 'sim', build: 'sim' } }, now);
      const tags = new Map(hosts.map((h) => [h.name, h.userns === false ? [] : ['capability:userns']]));
      const report = liveDispatch(root, now, { launch: () => process.pid,
        room: (lane) => (lane === 'pregate' || lane === 'hand-placement' ? hostsFor(lane).map((host) => ({ host, free: 1, tags: tags.get(host) ?? [] })) : []) });
      const picked = report.launched.map((j) => j.host!).sort();
      ctx.recorder.event('judge.hand-pad', { label, picked, waiting: report.waiting?.length ?? 0 });
      return picked;
    };
    const gate = (load: number): Host => ({ name: 'synthetic-gate', role: 'gate', load });
    const pad = (n: number, load: number, userns?: boolean): Host => ({ name: `synthetic-pad-${n}`, role: 'hand', load, ...(userns === undefined ? {} : { userns }) });
    try {
      // The live shape: busy gate, one busy pad, two idle pads → exactly one idle pad works.
      assert.deepEqual(pass('busy-gate', [gate(BUSY), pad(1, BUSY), pad(2, IDLE), pad(3, IDLE)]), ['synthetic-pad-2']);
      assert.deepEqual(pass('both-idle', [gate(IDLE), pad(1, IDLE), pad(2, IDLE)]), ['synthetic-gate', 'synthetic-pad-1']);
      // A gate that is also a hand machine fills the gate place only: the pad place stays with the next machine.
      assert.deepEqual(pass('dual-role', [{ ...gate(IDLE), also: 'hand' }, pad(1, IDLE), pad(2, IDLE)]), ['synthetic-gate', 'synthetic-pad-1']);
      // A pad that cannot run the proof does not hold the seat of one that can.
      assert.deepEqual(pass('unfit-pad', [gate(BUSY), pad(1, IDLE, false), pad(2, IDLE)]), ['synthetic-pad-2']);
      assert.deepEqual(pass('all-busy', [gate(BUSY), pad(1, BUSY), pad(2, BUSY)]), []);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally {
      for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      resetResourceFactsCache();
    }
  },
}];
