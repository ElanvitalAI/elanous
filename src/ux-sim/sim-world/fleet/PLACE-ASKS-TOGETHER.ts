// PLACE-ASKS-TOGETHER — the loads of all hosts and the relay keys are asked at once, before the ledger's turn, and one silent host costs only itself.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { probeHost, probeHostAsync, type HostProbe } from '../../../kit/resource-facts/host-probe.js';
import { loadFleetConductorPolicy, measureHostLoads, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { relayKeys } from '../../../kit/fleet-conductor/mission-door.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'PLACE-ASKS-TOGETHER', T0 = Date.parse('2026-12-23T10:00:00Z'), MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Loads and relay keys are asked for all hosts at once before the ledger turn; a silent host costs only itself',
  async run(ctx) {
    // C1 · E1: six hosts with readings of ten minutes ago, one of them silent. One question for all, no question inside the turn, five starts.
    {
      const dir = join(ctx.universeRoot, 'c1', 'loop-agents', 'fleet-conductor'), hosts = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(hosts.map((_h, i) => [`G${i}`, goal(`G${i}`, 'verified')])), batches: {}, pregates: {} }));
      const readAt = new Map(hosts.map(h => [h, T0 - 10 * MIN])), asked: string[][] = [], one: string[] = [], started: string[] = [];
      let heldWhileAsking = false;
      const base = loadFleetConductorPolicy();
      const ports: Partial<ConductorPorts> = {
        clock: () => T0, hosts: (_p, r) => (r ? r.candidates.map(c => c.host) : hosts), resourceRoom: (_h, n) => ({ cap: 1, left: Math.max(0, 1 - n), slots: 1 }),
        batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(readAt.get(h)!).toISOString() }),
        preemptible: () => false, throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'sim' }), mail: () => true,
        brain: async () => 'brief', readBatch: () => null, endedBatches: async () => [],
        measureLoad: h => { one.push(h); return h !== 'h6'; },
        measureLoads: async hs => {
          asked.push([...hs]);
          await Promise.resolve();
          heldWhileAsking ||= turnHolder({ dir }) !== null;
          const said = hs.filter(h => h !== 'h6');
          for (const h of said) readAt.set(h, T0);
          return said;
        },
        launch: h => { started.push(h); return { ok: true, detail: 'started' }; },
      };
      const d: ConductorDeps = { dir, now: new Date(T0), liveNow: () => new Date(T0), runId: 'sim', policy: { ...base, placement: { ...base.placement, launchConcurrency: 6 } }, ports: ports as ConductorPorts };
      await nodeRefill(d, []);
      const said = readFileSync(join(dir, 'events.jsonl'), 'utf8');
      assert.deepEqual(asked, [hosts], `one question for all hosts: ${said.slice(-1500)}`);
      assert.equal(heldWhileAsking, false, 'nobody holds the ledger while the hosts are asked');
      assert.deepEqual(one, [], 'no host is asked again inside the turn');
      assert.deepEqual(started.sort(), ['h1', 'h2', 'h3', 'h4', 'h5'], 'the silent host gets nothing, the others are filled');
      assert.equal(Object.values(readLedger(d).goals).filter(g => g.status === 'verified').length, 1);
    }

    // C2: The question itself goes to the hosts side by side, at most `side` at a time, and one that throws takes no other with it.
    {
      let now = 0, most = 0;
      const probe = async (host: string): Promise<HostProbe> => {
        most = Math.max(most, ++now);
        await new Promise(r => setTimeout(r, 20));
        now--;
        if (host === 'bad') throw new Error('no route');
        return { host, reachable: host !== 'off', load1: host === 'off' ? null : 1, ncpu: 8 };
      };
      const said = await measureHostLoads(['a', 'bad', 'b', 'off', 'c', 'd'], { ledgerPath: join(ctx.universeRoot, 'world.jsonl') }, 3, probe as typeof probeHostAsync);
      assert.deepEqual(said.sort(), ['a', 'b', 'c', 'd']);
      assert.equal(most, 3);
    }

    // C4: A key that still lasts is not renewed, a ledger that cannot be read means asking, and one renewal that breaks takes no other with it.
    {
      const renewals: string[] = [];
      const keys = await relayKeys(['lasts', 'short', 'unread', 'breaks', 'refused'], 2, {
        lasts: h => { if (h === 'unread') throw new Error('ledger'); return h === 'lasts'; },
        renew: async h => { renewals.push(h); if (h === 'breaks') throw new Error('gone'); return h !== 'refused'; },
        answer: (_h, renewed) => renewed ? { ok: true, url: 'http://relay' } : { ok: false, why: 'refused' },
      });
      assert.deepEqual(renewals.sort(), ['breaks', 'refused', 'short', 'unread']);
      assert.deepEqual([...keys].filter(([, k]) => k.ok).map(([h]) => h).sort(), ['lasts', 'short', 'unread']);
      assert.equal(keys.size, 5);
    }

    // C3: Asked either way, a host gives the same reading: a Linux host, a silent one, and a Windows one that needs the second question.
    for (const kind of ['linux', 'silent', 'windows'] as const) {
      const say = (argv: readonly string[]) => {
        const windows = argv.some(a => /powershell/iu.test(a));
        if (kind === 'silent') return { status: 255, stdout: '', stderr: 'ssh: connect to host x port 22: Operation timed out' };
        if (kind === 'windows' && !windows) return { status: 1, stdout: '', stderr: "'sysctl' is not recognized" };
        return { status: 0, stdout: '8\n1.50\n33554432\n104857600\n', stderr: '' };
      };
      const deps = { tailnetPresence: () => 'online', timeoutMs: 5_000 };
      const sync = probeHost('sim-host-x', { ...deps, ssh: ((_c: string, argv: string[]) => say(argv)) as never });
      assert.deepEqual(await probeHostAsync('sim-host-x', deps, async argv => say(argv)), sync);
      assert.equal(sync.reachable, kind !== 'silent', `${kind}: ${JSON.stringify(sync)}`);
    }
    return { ok: true };
  },
}];
