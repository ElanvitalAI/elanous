// ROUND-ASKS-TOGETHER — a pass asks versions, loads, keys and lists at the same time, waits a short while, and counts the free seats from one reading.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { relayKeys } from '../../../kit/fleet-conductor/mission-door.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'ROUND-ASKS-TOGETHER', T0 = Date.parse('2026-12-23T14:00:00Z'), MIN = 60_000;
const later = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A pass asks everything it may ask at the same time, a late host misses that pass only, and no goal starts twice',
  async run(ctx) {
    const world = (name: string, hosts: readonly string[], goals: number) => {
      const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(Array.from({ length: goals }, (_g, i) => [`G${i}`, goal(`G${i}`, 'verified')])), batches: {}, pregates: {} }));
      const started: string[] = [], base = loadFleetConductorPolicy(), at = new Map(hosts.map(h => [h, T0 - 10 * MIN]));
      const ports: Partial<ConductorPorts> = {
        clock: () => T0, hosts: (_p, r) => (r ? r.candidates.map(c => c.host) : [...hosts]), resourceRoom: (_h, n) => ({ cap: 1, left: Math.max(0, 1 - n), slots: 1 }),
        batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(at.get(h)!).toISOString() }),
        preemptible: () => false, throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'sim' }), mail: () => true,
        brain: async () => 'brief', readBatch: () => null, endedBatches: async () => [], measureLoad: () => false,
        measureLoads: async hs => { for (const h of hs) at.set(h, T0); return hs; },
        launch: (_h, _b, goals) => { started.push(...goals.map(g => g.id)); return { ok: true, detail: 'started' }; },
      };
      const d = (runId: string, more: Partial<ConductorPorts> = {}, wait = 12): ConductorDeps => ({ dir, now: new Date(T0), liveNow: () => new Date(T0), runId,
        policy: { ...base, refill: { ...base.refill, aheadWaitSec: wait }, placement: { ...base.placement, launchConcurrency: 6 } }, ports: { ...ports, ...more } as ConductorPorts });
      const last = (kind: string): Record<string, any> => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).filter(e => e.kind === kind).at(-1);
      return { dir, d, started, last, at };
    };

    // C1: versions, loads and the list of main repairs are all under way before the first of them has its answer.
    {
      const w = world('c1', ['h1', 'h2'], 2), under = new Set<string>();
      let most = 0;
      const slow = async <T>(name: string, value: T): Promise<T> => { under.add(name); most = Math.max(most, under.size); await later(30); under.delete(name); return value; };
      await nodeRefill(w.d('sim', {
        installedVersionsAhead: () => slow('versions', null), openRepairs: () => { throw new Error('asked again'); }, openRepairsAhead: () => slow('repairs', []),
        measureLoads: async hs => { await slow('loads', 0); for (const h of hs) w.at.set(h, T0); return hs; },
      }), []);
      assert.equal(most, 3, 'the three questions stand side by side');
      const steps = w.last('refill').steps as Record<string, number>;
      for (const s of ['ask', 'line', 'place', 'start']) assert.equal(typeof steps[s], 'number', `the pass says how long «${s}» took`);
      assert.equal(new Set(w.started).size, w.started.length);
      assert.equal(w.started.length, 2);
    }

    // C2 · E1: One host says nothing for far longer than a pass waits. The pass goes on and the other hosts get work.
    {
      const w = world('c2', ['h1', 'h2', 'h3'], 3), at = Date.now();
      let free!: () => void;
      const never = new Promise<void>(r => { free = r; });
      await nodeRefill(w.d('sim', { installedVersionsAhead: async h => { if (h === 'h3') await never; return null; } }, 0.2), []);
      assert.ok(Date.now() - at < 10_000, 'nobody waits for the silent host');
      assert.deepEqual(w.last('versions-read-ahead').late, ['h3']);
      assert.ok(w.started.length >= 2, `the others are filled: ${w.started}`);
      assert.equal(new Set(w.started).size, w.started.length);
      free();
    }

    // C3 · E2: A renewal that takes long is not started a second time, holds up no key that lasts, and its host is judged by the key it has until then.
    {
      const renewals: string[] = [];
      let done!: (ok: boolean) => void;
      const slow = new Promise<boolean>(r => { done = r; });
      const ask = { lasts: (h: string) => h.startsWith('good'), renew: (h: string) => { renewals.push(h); return slow; },
        answer: (h: string, renewed: boolean) => renewed || h === 'old-but-long' ? { ok: true as const, url: 'http://relay' } : { ok: false as const, why: 'renewal under way' } };
      const hosts = [`due-${ctx.seed}`, 'old-but-long', 'good-1', 'good-2'], open = (m: Map<string, { ok: boolean }>) => [...m].filter(([, k]) => k.ok).map(([h]) => h).sort();
      assert.deepEqual(open(await relayKeys(hosts, 1, ask, 20)), ['good-1', 'good-2', 'old-but-long']);
      assert.deepEqual(open(await relayKeys(hosts, 1, ask, 20)), ['good-1', 'good-2', 'old-but-long']);
      assert.equal(renewals.filter(h => h.startsWith('due')).length, 1, `one renewal for one host: ${renewals}`);
      done(true);
      assert.equal(open(await relayKeys(hosts, 2, ask)).length, 4, 'when it is through, the host is in again');
    }

    // C4: The count of free seats reads the facts once for all hosts, not once for each question.
    {
      const hosts = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], w = world('c4', hosts, 0);
      let read = 0;
      await nodeRefill(w.d('sim', { roomReader: () => { read++; return (_h, n) => ({ cap: 1, left: Math.max(0, 1 - n), slots: 1 }); }, resourceRoom: () => { throw new Error('one reading for each question'); } }), []);
      assert.equal(read, 1, `nothing to do, so one count: ${read}`);
    }

    // C6 · LOADS-AT-THE-TURN: the pass stood in line so long that every load it had read is too old. All are read once more together, none one by one.
    for (const silent of [false, true]) {
      const hosts = ['h1', 'h2', 'h3'], w = world(silent ? 'c6-silent' : 'c6', hosts, 3), singles: string[] = [], together: string[][] = [];
      let now = T0, line!: () => void;
      const read = new Promise<void>(r => { line = r; });
      const read1 = { clock: () => now, measureLoad: (h: string) => { singles.push(h); w.at.set(h, now); return true; },
        measureLoads: async (hs: readonly string[]) => {
          together.push([...hs]); const said = silent && together.length > 1 ? hs.filter(h => h !== 'h3') : hs;
          for (const h of said) w.at.set(h, now);
          line(); return said;
        },
        openRepairsAhead: async () => { await read; await later(5); now += 4 * MIN; return []; } };
      await nodeRefill({ ...w.d('sim', read1), liveNow: () => new Date(now) }, []);
      assert.deepEqual(singles, [], `no load is asked for alone: ${singles}`);
      assert.deepEqual(together.map(t => t.length), [3, 3], 'once before the line and once at the turn');
      assert.equal(w.started.length, silent ? 2 : 3, silent ? 'the silent host is left out, the others are filled' : 'every seat is filled');
      assert.deepEqual(w.last('loads-at-turn').silent, silent ? ['h3'] : undefined);
    }

    // C5 · E3: Two passes at the same time. Each goal starts once.
    {
      const w = world('c5', ['h1', 'h2', 'h3', 'h4'], 4);
      const slow = { installedVersionsAhead: async () => { await later(20); return null; } };
      await Promise.all([nodeRefill(w.d('one', slow), []), nodeRefill(w.d('two', slow), [])]);
      assert.deepEqual([...w.started].sort(), ['G0', 'G1', 'G2', 'G3']);
      assert.equal(Object.values(readLedger(w.d('look')).batches).filter(b => b.state === 'placed').length, 4);
    }
    return { ok: true };
  },
}];
