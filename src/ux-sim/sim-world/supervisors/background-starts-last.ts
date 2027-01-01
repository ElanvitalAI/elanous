// BACKGROUND-STARTS-LAST — 12-30 01:47 KST: 71 landing checks waited, 11 ran, and 21 checks nobody waits for stood in the same lane for up to 60 minutes each.
// The limit of two was on asking: what was already asked for still started, also while a landing check waited.
// Real: the desk pass, the desk's files, the shipped job kinds and the file of the holds. Synthetic: one server, its free places, and the runner.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finish, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOSTS = ['synthetic-1', 'synthetic-2', 'synthetic-3'];
/** Servers the desk may give a check to: hand servers, 32 cores, 128 GB, everything they need measured. */
export function syntheticCheckServers(ledgerPath: string, at: string, hosts: readonly string[]): void {
  const tags = ['billing:spot', 'role:hand', 'capability:userns', 'capability:gate-mirror'];
  const seen = ['base', 'gate_role', 'impl_role', 'unheld', 'disk', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'], readiness = { verdict: 'ready', at, passed: seen, failed: [] };
  const capability = Object.fromEntries(['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'].map(k => [k, { ok: true, at, last_pass: at, probe: k, detail: 'passed' }]));
  recordWorldEvents(hosts.map(host => ({ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: `vm:${host}`, host, mode: 'owner', kind: 'vm', registered: true, meta: { paid: true, paidApproved: true, ncpu: 32, load1: 1, loadAt: at,
    memAvailGb: 128, diskFreeMb: 500_000, factsAt: at, registryHealth: 'ready', health: 'healthy', registryState: 'active', preemptible: true, roles: ['hand'], readiness, capability, guardian: { capacity: { cores: 32, memGb: 128, memTotalGb: 128 } }, spotProfile: { tailnetIp: null, ramGiB: 128 }, tags } } })) as unknown as Parameters<typeof recordWorldEvents>[0], ledgerPath);
  resetResourceFactsCache();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BACKGROUND-STARTS-LAST',
  title: 'A check nobody waits for starts only while no landing check of its lane waits, and only a few of them run',
  async run(ctx) {
    const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_PHASE_OFF'], before = keys.map(k => [k, process.env[k]] as const);
    const min = 60_000, start = Date.now() - 20 * min, base = join(ctx.universeRoot, `background-${ctx.seed}`), ledgerPath = join(base, 'world.sqlite');
    mkdirSync(base, { recursive: true });
    Object.assign(process.env, { RESOURCE_FACTS_LEDGER: ledgerPath, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' });
    /** A desk of its own with twelve waiting background checks, asked for before anything else. */
    const desk = (name: string) => {
      const root = join(base, name); mkdirSync(root, { recursive: true }); process.env.ELANOUS_STATE_DIR = root;
      const store = liveDeskStore(root), kinds = loadJobKinds(); let turn = 0;
      const ask = (kind: 'cheap-check' | 'main-suite', pr: number, more: Record<string, string> = {}) =>
        submit(store, kinds, { kind, by: kind === 'main-suite' ? kind : 'land-graph-rehome', params: { pr: String(pr), head: String(pr).repeat(8), main: 'a'.repeat(40), ...(kind === 'main-suite' ? { night: '2026-12-30', piece: String(pr) } : {}), ...more } }, start + turn++ * 10_000).job.key;
      for (let pr = 10001; pr <= 10012; pr++) ask('main-suite', pr);
      const pass = (free: number, hosts = HOSTS) => {
        const r = liveDispatch(root, start + turn++ * 10_000, { launch: () => process.pid, room: lane => (lane === 'cheap-check' ? hosts.map(host => ({ host, free })) : []), laneCap: () => 40, sameHead: () => () => null });
        const of = (status: string) => store.list('main-suite-').filter(j => j.status === status).length;
        return { started: r.launched.map(j => store.read(j.key)!.params.pr!).join(), running: of('running'), waiting: of('queued'), why: [...new Set((r.waiting ?? []).filter(w => w.kind === 'main-suite').map(w => w.why))].join() };
      };
      const end = (key: string) => { const j = store.read(key)!; finish(store, key, j.attempt, { rc: 0, why: 'sim' }, start + turn++ * 10_000); };
      return { root, store, ask, pass, end };
    };
    const COUNT = 'background: enough of its kind run', OTHERS = 'background: another job of its lane waits';
    try {
      const at = new Date(start).toISOString(); syntheticCheckServers(ledgerPath, at, HOSTS);

      // One free place: the landing check gets it, although twelve others asked first.
      const one = desk('one-place'); one.ask('cheap-check', 20001);
      const onePlace = one.pass(1, ['synthetic-1']); assert.equal(onePlace.started, '20001'); assert.equal(onePlace.running, 0); assert.equal(onePlace.waiting, 12);

      // Many free places: the landing check, then as many of the twelve as the kind allows. The rest of the places stays free, also in the next pass.
      const max = loadJobKinds().kinds.get('main-suite')!.backgroundMax!; assert.equal(max, 8);
      const wide = desk('many-places'); wide.ask('cheap-check', 20001);
      const many = wide.pass(8); assert.match(many.started, /^20001,/u); assert.deepEqual([many.running, many.waiting, many.why], [max, 12 - max, COUNT]);
      assert.deepEqual(wide.pass(8), { started: '', running: max, waiting: 12 - max, why: COUNT });
      // One ends: exactly one more starts.
      wide.end(wide.store.list('main-suite-').find(j => j.status === 'running')!.key);
      const next = wide.pass(8); assert.deepEqual([next.started, next.running, next.waiting, next.why], ['10009', max, 12 - max - 1, COUNT]);

      // The night's case: there is room, but the landing check cannot take it now (this server failed it). It still waits, so nothing starts beside it.
      const stuck = desk('landing-check-waits'), key = stuck.ask('cheap-check', 20001, { failed_host: 'synthetic-1' });
      assert.deepEqual(stuck.pass(8, ['synthetic-1']), { started: '', running: 0, waiting: 12, why: OTHERS });
      const job = stuck.store.read(key)!, { failed_host: _gone, ...params } = job.params; stuck.store.write({ ...job, params });
      assert.match(stuck.pass(8, ['synthetic-1']).started, /^20001,10001/u);

      // A landing check that waits for the end of a hold asks for no place: it does not keep the others back for days.
      const held = desk('held'); mkdirSync(join(held.root, 'land-graph'), { recursive: true });
      writeFileSync(join(held.root, 'land-graph', 'holds.json'), JSON.stringify({ 20001: { reason: 'DIRECTOR reads it first', by: 'OP', at } }));
      held.ask('cheap-check', 20001); assert.match(held.pass(8).started, /^10001,/u);

      // They wait by design while others wait: half an hour without a start is no alarm for them, a day is.
      const calls = (root: string) => readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! }).filter(r => r.key.startsWith('job-kind-standstill:')).map(r => r.key.slice(20)).sort();
      const wait = desk('a-day'); wait.ask('cheap-check', 20001);
      const full = (minutes: number) => liveDispatch(wait.root, start + minutes * min, { launch: () => null, room: () => [], laneCap: () => 40, sameHead: () => () => null });
      full(60); assert.deepEqual(calls(wait.root), ['cheap-check']);
      full(24 * 60 - 1); assert.deepEqual(calls(wait.root), ['cheap-check']);
      full(24 * 60 + 15); assert.deepEqual(calls(wait.root), ['cheap-check', 'main-suite']);
      ctx.recorder.event('background-starts-last', { onePlace, next });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e).replace(/\s+/g, ' ').slice(0, 900)); }
    finally { for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v; resetResourceFactsCache(); }
  },
}];
