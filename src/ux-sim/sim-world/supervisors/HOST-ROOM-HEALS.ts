// The named scene exercises the shipped tick itself; the older proof remains intact below.
import { roomTick, loadRoomPolicy, ROOM_BY } from '../../../guardian/host-room.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility, ROUTE_PURPOSES, type RoutePurpose } from '../../../kit/resource-facts/route.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as proofScenarios } from './GOAL-HOST-ROOM-HEALS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = proofScenarios.find(s => s.id === 'GOAL-HOST-ROOM-HEALS-PROOF');
if (!base) throw new Error('Expected the existing proof to exist, observed no proof scene');
const kb = 2 ** 20;
type Reading = { free: number; swap?: number; avail?: number };
function check(label: string, observed: unknown, expected: unknown) {
  if (JSON.stringify(observed) !== JSON.stringify(expected))
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
}

function universe(root: string, paid = false, tags: string[] = []) {
  mkdirSync(root, { recursive: true });
  const ledger = join(root, 'events.jsonl'), marker = join(root, 'work-folder');
  writeFileSync(marker, 'keep');
  let now = Date.parse('2026-12-22T19:36:00Z');
  const policy = { ...loadRoomPolicy(), clean: 0 as const, clean_host: '', test_folders_host: '' };
  recordWorldEventsWith(ledger, () => ['disk', 'swap', 'healthy'].map(host => ({ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'sim',
    actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, meta: { health: 'healthy', paid, paidApproved: true, ncpu: 18, tags: ['role:hand', 'role:gate', 'role:review', 'role:test', 'role:burst', ...tags] } } })));
  const facts = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), new Date(now)).actors, now: new Date(now), ledger: null, policy: null }).hosts;
  const commands: string[] = [];
  return {
    policy,
    async tick(disk: Reading, swap: Reading = { free: 900 }) {
      now += 5 * 60_000;
      const result = await roomTick(root, { hosts: facts(), ledger, now: () => new Date(now), policy, hqHost: 'sim-hq', ssh: async (host, script) => {
        commands.push(script);
        const r = host === 'disk' ? disk : host === 'swap' ? swap : { free: 900 };
        return { status: 0, stdout: `FREE ${Math.ceil(r.free * kb)}\nTOTAL ${1800 * kb}\nRAM ${64 * kb}\nSWAP ${Math.ceil((r.swap ?? 0) * kb)}\nAVAIL ${Math.ceil((r.avail ?? 40) * kb)}\nOLD /tmp/old-work\n`, stderr: '', startMs: now, endMs: now };
      } });
      check('The shipped room tick must answer successfully', result.outcome, 'ok');
      return result;
    },
    cases(host: string) { return failures(root).filter(f => f.by === ROOM_BY && f.ref === host); },
    realHolds() { return readResourceLedger(ledger).filter(e => e.event === 'world-actor' && e.by === 'loop:heal/room').length; },
    takes(host: string, purpose: RoutePurpose) {
      const result = eligibility(facts().find(f => f.host === host)!, purpose, undefined, { policy: null, done: null } as never, now);
      if (!result.ok && !result.why.startsWith('short of room')) throw new Error(`${host} must be routable except for room: expected room hold or acceptance, observed ${result.why}`);
      return result.ok;
    },
    routes(row: string, host: string, stage: 'act' | 'less' | 'stop' | 'recovered') {
      for (const purpose of ROUTE_PURPOSES) {
        const expected = stage !== 'stop' && (stage !== 'less' || !policy.less_stops.includes(purpose));
        check(`${row} ${host} at ${stage} must route ${purpose} according to the room policy`, this.takes(host, purpose), expected);
      }
    },
    untouched() {
      check('The work folder must not be deleted or changed', readFileSync(marker, 'utf8'), 'keep');
      check('Room probes must not issue deletion commands', commands.some(c => /\brm\b|-delete|\bkill\b/u.test(c)), false);
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...base, id: 'HOST-ROOM-HEALS',
  async run(ctx) {
    // The runner's TMPDIR may live under production ~/.elanous, where test ledger writes are refused.
    // This unique test universe stays outside that protected tree, including for the inherited proof.
    const isolated = mkdtempSync('/tmp/host-room-scene-');
    ctx = { ...ctx, universeRoot: isolated };
    try {
      // U1: synthetic disk readings enter the exported production tick, not a shadow simulator.
      const event = universe(join(ctx.universeRoot, 'real-tick-event'));
      const line = event.policy.classes.local;
      const act = await event.tick({ free: line.act_gb - 1 });
      check('U1 real tick must admit one short disk host', [act.short, event.cases('disk').length, event.takes('disk', 'pregate')], [['disk:act'], 1, true]);
      const less = await event.tick({ free: line.less_gb - 1 });
      check('U1 real tick must reduce work and route it to the healthy host', [less.short, event.cases('disk').length, event.takes('disk', 'pregate'), event.takes('disk', 'review'), event.takes('healthy', 'pregate'), event.realHolds()], [['disk:less'], 1, false, true, true, 1]);
      const stop = await event.tick({ free: line.stop_gb - 1 });
      check('U1 real tick must stop new work without duplicating the case', [stop.short, event.cases('disk').length, event.takes('disk', 'pregate'), event.takes('disk', 'review')], [['disk:stop'], 1, false, false]);
      event.untouched();
      const recovered = await event.tick({ free: line.act_gb * event.policy.release_ratio + 1 });
      check('U1 real tick must close the case and restore work after remeasurement', [recovered.short, event.cases('disk').length, event.cases('disk')[0]?.closed !== undefined, event.takes('disk', 'pregate'), event.takes('disk', 'review')], [[], 1, true, true, true]);
      event.untouched();
      // C1 and U1: both hosts are measured together by the shipped tick and routed from its real ledger.
      const w = universe(join(ctx.universeRoot, 'host-room-rows'));
      const p = w.policy, local = p.classes.local, hotSwap = 64 * (p.swap.act_ratio + 0.1), lowMem = p.swap.less_free_gb / 2;
      check('C1/U1 shipped policy must not authorize deletion in this scene', [loadRoomPolicy().clean, loadRoomPolicy().clean_host, loadRoomPolicy().test_folders_host], [0, '', '']);
      const hot = { free: 900, swap: hotSwap, avail: lowMem };
      await w.tick({ free: local.act_gb - 1 }, hot);
      for (const row of ['C1', 'U1']) { w.routes(row, 'disk', 'act'); w.routes(row, 'swap', 'less'); }
      check('C1/U1 each short host must have one open case', [w.cases('disk').length, w.cases('swap').length, w.cases('disk')[0]?.closed, w.cases('swap')[0]?.closed], [1, 1, undefined, undefined]);
      check('C1/U1 act must keep disk work and swap shortage must block heavy work', [w.takes('disk', 'pregate'), w.takes('disk', 'review'), w.takes('swap', 'pregate')], [true, true, false]);
      await w.tick({ free: local.less_gb - 1 }, hot);
      for (const row of ['C1', 'U1']) { w.routes(row, 'disk', 'less'); w.routes(row, 'healthy', 'act'); }
      check('C1 less must block heavy disk work but keep reviews', [w.takes('disk', 'pregate'), w.takes('disk', 'review')], [false, true]);
      check('U1 less must route heavy work to the healthy server with one case per short server', [w.takes('disk', 'pregate'), w.takes('healthy', 'pregate'), w.cases('disk').length, w.cases('swap').length], [false, true, 1, 1]);
      await w.tick({ free: local.stop_gb - 1 }, hot);
      for (const row of ['C1', 'U1']) w.routes(row, 'disk', 'stop');
      check('C1/U1 stop must block all new disk work', [w.takes('disk', 'pregate'), w.takes('disk', 'review'), w.cases('disk').length, w.cases('swap').length], [false, false, 1, 1]);
      w.untouched();
      // High swap remains: memory has crossed the ordinary threshold but not the release threshold.
      const between = (p.swap.less_free_gb + p.swap.less_free_gb * p.release_ratio) / 2;
      await w.tick({ free: local.stop_gb - 1 }, { free: 900, swap: hotSwap, avail: between });
      check('U1 swap must remain admitted below its memory release threshold', [w.cases('swap').length, w.cases('swap')[0]?.closed], [1, undefined]);
      w.routes('U1 swap memory hysteresis', 'swap', 'less');
      await w.tick({ free: local.act_gb * p.release_ratio + 1 }, { free: 900, swap: 0, avail: p.swap.less_free_gb * p.release_ratio + 1 });
      for (const row of ['C1', 'U1']) { w.routes(row, 'disk', 'recovered'); w.routes(row, 'swap', 'recovered'); }
      check('C1/U1 remeasurement must close both cases and restore work', [w.cases('disk')[0]?.closed !== undefined, w.cases('swap')[0]?.closed !== undefined, w.takes('disk', 'pregate'), w.takes('disk', 'review'), w.takes('swap', 'pregate')], [true, true, true, true, true]);
      w.untouched();
      // E1: a fixed cloud host is fixed whether billed or owned.
      for (const paid of [false, true]) {
        const cloud = universe(join(ctx.universeRoot, `cloud-${paid}`), paid, ['cloud:aws']);
        const free = (p.classes.fixed.act_gb + p.classes.local.less_gb) / 2;
        check('E1 cloud test disk must lie between fixed intake and local reduction', free >= p.classes.fixed.act_gb && free < p.classes.local.less_gb, true);
        await cloud.tick({ free });
        cloud.routes(`E1 cloud paid=${paid}`, 'disk', 'act');
        check(`E1 cloud paid=${paid} must not be admitted and must accept work`, [cloud.cases('disk').length, cloud.takes('disk', 'pregate'), cloud.takes('disk', 'review')], [0, true, true]);
      }
      const swap = universe(join(ctx.universeRoot, 'swap-only'));
      await swap.tick({ free: 900, swap: 64 * p.swap.act_ratio, avail: p.swap.less_free_gb });
      swap.routes('E1 swap with enough memory', 'disk', 'act');
      check('E1 swap at threshold with enough memory must be admitted without blocking work', [swap.cases('disk').length, swap.takes('disk', 'pregate'), swap.takes('disk', 'review'), swap.takes('disk', 'ta-launch')], [1, true, true, true]);
      return await base.run(ctx);
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { rmSync(isolated, { recursive: true, force: true }); }
  },
}];