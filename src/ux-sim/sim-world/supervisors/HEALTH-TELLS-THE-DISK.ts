// HEALTH-TELLS-THE-DISK · test universe: the guardian's real pulse writer and readiness sweep on a ledger of its own; only ssh answers are made up.
// S: 12-24 a Mac had 22 GB left. Its readiness said «not-ready: disk», its health said «healthy», and the disk hold never came.
// Q: does a server short of disk say so in one word, take no new work, and come back without a person?
import assert from 'node:assert/strict';
import type { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness } from '../../../kit/host-readiness/live.js';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { readWorldView } from '../../../resource-ledger/room-view.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEALTH-TELLS-THE-DISK', title: 'A server short of disk says so, takes no new work, and comes back by itself',
  async run(ctx) {
    const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'], saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    const root = mkdtempSync('/tmp/sim-health-disk-'), ledger = join(root, 'world.jsonl'); mkdirSync(join(root, 'state'));
    try {
      Object.assign(process.env, { ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(root, 'facts.json') });
      writeFileSync(process.env.RESOURCE_FACTS_POLICY!, '{"hosts":{"tagged":{"paid":true,"preemptible":true},"declared":{"hq":true}}}');
      let now = Date.parse('2026-12-24T01:00:00Z');
      const free: Record<string, number> = { mac: 300, idle: 300, fixed: 300, spot: 300, closed: 300, person: 300, tagged: 300, hq: 300, declared: 300 };
      const cloud = { fixed: ['cloud:sim', 'billing:ondemand'], spot: ['cloud:sim', 'billing:spot'], tagged: ['cloud:sim'] } as Record<string, string[]>;
      recordWorldEvents(Object.keys(free).map(host => ({ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'SIM', actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host,
        meta: { roles: ['test', 'gate'], tags: ['role:test', 'role:gate', ...cloud[host] ?? []], ...(host !== 'tagged' && { paid: !!cloud[host], preemptible: host === 'spot' }), health: 'healthy', registryHealth: 'ready',
          ...(host === 'closed' && { health: 'reserved', healthNote: 'maintenance window', maintenance: { phase: 'maintenance' } }),
          ...(host === 'person' && { health: 'reserved', healthNote: 'kept free for a demo' }), ...(host === 'hq' && { hq: true }) } } })), ledger);
      const facts = () => { resetResourceFactsCache(); return resourceFacts({ now: new Date(now), fresh: true }).hosts; };
      const row = (host: string) => readWorldView(ledger, new Date(now)).actors.find(a => a.id === `host:${host}`)!.meta as Record<string, any>;
      const pulse = (host: string, factsOnly = false) => { now += 60_000; writeHostFacts([{ host, reachable: true, load1: 1, ncpu: 16, memAvailGb: 64, diskFreeMb: free[host]! * 1024, room: facts().find(f => f.host === host)!, ...(factsOnly && { factsOnly }) }], new Date(now), ledger); };
      const policy = { ...loadReadinessPolicy(), required: new Set(['ssh', 'disk'] as const), native: [] };
      const sweep = async (host: string) => { now += 60_000; const at = now;
        await sweepReadiness({ policy, done: null, hosts: facts().filter(f => f.host === host), now: () => new Date(at), writeRows: rows => liveWriteRows(rows, ledger, new Date(at)),
          ssh: async () => ({ status: 0, stderr: '', startMs: at, endMs: at, stdout: `epoch=${at / 1000}\ndisk_free_kb=${free[host]! * 1048576}\nroot_free_kb=${free[host]! * 1048576}\nmem_total_kb=${64 * 1048576}\ngate_mirror=ok\n` }) }); };
      const says = (host: string) => [row(host).health, String(row(host).healthNote ?? '')];
      const takes = (host: string) => { const r = eligibility(facts().find(f => f.host === host)!, 'cheap-check', undefined, undefined, now); return r.ok ? 'yes' : r.why; };

      // A Mac with room works. At 22 GB the pulse alone holds it: no clean-up ever ran there.
      pulse('mac'); await sweep('mac'); assert.deepEqual([says('mac'), takes('mac')], [['healthy', ''], 'yes']);
      free.mac = 22; pulse('mac');
      assert.deepEqual([row('mac').diskGc, row('mac').diskHold.why, says('mac')], [undefined, '22 GB free, 50 GB needed', ['reserved', 'disk pressure — 22 GB free, 50 GB needed']]);
      assert.notEqual(takes('mac'), 'yes');
      await sweep('mac'); assert.deepEqual([row('mac').readiness.verdict, row('mac').readiness.failed], ['not-ready', ['disk']]);
      ctx.recorder.event('disk.short', { says: says('mac'), takes: takes('mac') });
      // A little above the line is not enough, so it does not flap. At 210 GB it comes back by itself.
      free.mac = 52; pulse('mac'); await sweep('mac'); assert.deepEqual([says('mac')[0], row('mac').readiness.verdict], ['reserved', 'not-ready']);
      free.mac = 210; pulse('mac'); assert.deepEqual([row('mac').diskHold, says('mac')], [null, ['reserved', 'not ready: disk']]); // measured, not yet judged
      await sweep('mac'); assert.deepEqual([says('mac'), row('mac').readiness.verdict, takes('mac')], [['healthy', ''], 'ready', 'yes']);
      pulse('mac'); assert.deepEqual([says('mac'), takes('mac')], [['healthy', ''], 'yes']);

      // The verdict alone changes the word, at once and for as long as it stands.
      free.idle = 45; await sweep('idle'); assert.deepEqual([says('idle'), takes('idle') === 'yes'], [['reserved', 'not ready: disk'], false]);
      free.idle = 60; await sweep('idle'); assert.deepEqual([says('idle'), takes('idle')], [['healthy', ''], 'yes']);
      // Each class has its own line, and the pulse that writes facts only holds and returns a server too.
      free.fixed = 35; free.spot = 26; for (const host of ['fixed', 'spot']) { pulse(host, true); await sweep(host); assert.deepEqual([says(host)[0], row(host).readiness.verdict], ['healthy', 'ready'], host); }
      free.fixed = 20; pulse('fixed', true); assert.deepEqual(says('fixed'), ['reserved', 'disk pressure — 20 GB free, 30 GB needed']);
      free.fixed = 32; pulse('fixed', true); assert.equal(says('fixed')[0], 'reserved'); // 33 is 1.1 times its line
      free.fixed = 33; pulse('fixed', true); assert.deepEqual([says('fixed'), row('fixed').diskHold], [['healthy', ''], null]);
      // Disk well again, verdict not yet: the word stays «reserved» until the next sweep.
      free.fixed = 20; pulse('fixed', true); await sweep('fixed'); free.fixed = 40; pulse('fixed', true); assert.deepEqual(says('fixed'), ['reserved', 'not ready: disk']);
      await sweep('fixed'); assert.deepEqual(says('fixed'), ['healthy', '']);
      // A spot whose own row does not say so (12-24: held at 30 GB for a line of 25) is measured as a spot by both.
      free.tagged = 26; pulse('tagged', true); await sweep('tagged'); assert.deepEqual([row('tagged').diskHold ?? null, row('tagged').readiness.verdict], [null, 'ready']);
      // HQ is never held this way, and a disk nobody measured changes nothing.
      free.hq = 10; pulse('hq', true); assert.deepEqual([row('hq').diskHold ?? null, says('hq')[0]], [null, 'healthy']);
      // Nor is an HQ that its row does not name, only the resolved facts (12-24: so was the real one), when the guardian asks about its old facts.
      now += 48 * 3_600_000; free.declared = 10; free.idle = 10; const asked: string[] = [];
      const ssh = ((_: string, argv: string[]) => { asked.push(argv[4]!); return { status: 0, stdout: Buffer.from(`8\n1\n${64 * 1048576}\n${free[argv[4]!]! * 1048576}\n`) }; }) as unknown as typeof spawnSync;
      runHostAvailabilityPulse([], new Date(now), root, { hosts: facts().filter(f => ['declared', 'idle'].includes(f.host)), probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => null, poolSize: () => 1, publish: () => {}, card: () => null }, ledger);
      assert.deepEqual(asked.sort(), ['declared', 'idle']); assert.equal(row('idle').diskHold?.why, '10 GB free, 50 GB needed'); // a worker asked the same way is held
      assert.deepEqual([row('declared').hq, row('declared').diskFreeMb, row('declared').diskHold ?? null, says('declared')], [undefined, 10_240, null, ['healthy', '']]);
      // Well again, and judged before the hold is lifted: that verdict still counts the hold, and one more sweep is enough.
      const held = () => row('idle').readiness.passed.includes('unheld');
      free.idle = 22; pulse('idle'); await sweep('idle'); free.idle = 210; await sweep('idle'); assert.equal(held(), false);
      pulse('idle'); assert.deepEqual([says('idle')[0], held()], ['healthy', false]); await sweep('idle'); assert.deepEqual([says('idle'), held(), takes('idle')], [['healthy', ''], true, 'yes']);
      free.mac = NaN; pulse('mac', true); assert.deepEqual([row('mac').diskHold, says('mac')[0]], [null, 'healthy']);
      // Somebody else's hold is not lifted: not by a disk that was short and is well again, not by a good verdict.
      const person = ['reserved', 'kept free for a demo'];
      free.person = 22; pulse('person', true); assert.deepEqual(says('person'), person); free.person = 300; pulse('person', true); assert.deepEqual(says('person'), person);
      await sweep('closed'); assert.deepEqual([row('closed').readiness.verdict, says('closed')], ['ready', ['reserved', 'maintenance window']]);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; resetResourceFactsCache(); rmSync(root, { recursive: true, force: true }); }
  },
}];
