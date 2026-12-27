// RESOURCE-FACTS-LAST-HOUR — Fallback to last-hour cached ledger on unreadable world ledger while lifecycle and purchase ops fail closed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { resetResourceFactsCache, resourceFacts, worldActorsCachePath } from '../../../kit/resource-facts/facts.js';
import { liveHostSpreadPolicy } from '../../../kit/resource-facts/host-spread.js';
import { hostsFor, pickHost } from '../../../kit/resource-facts/route.js';
import { burstPoolHosts } from '../../../res-graphs/burst.js';
import { discoverCatalog, loadCatalog } from '../../../res-graphs/capacity.js';
import { onboardHost } from '../../../res-graphs/onboard-door.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetRoomViewMemory } from '../../../resource-ledger/room-view.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RESOURCE-FACTS-LAST-HOUR',
    title: 'Fallback to last-hour cached ledger on unreadable world ledger while lifecycle and purchase ops fail closed',
    async run(ctx) {
      const stateDir = join(ctx.universeRoot, 'state');
      const ledgerPath = join(ctx.universeRoot, 'world-ledger.jsonl');
      const policyFile = join(ctx.universeRoot, 'policy.json');
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(policyFile, JSON.stringify({ hosts: {} }));

      const saved = {
        state: process.env.ELANOUS_STATE_DIR,
        source: process.env.ELANOUS_STATE_DIR_SOURCE,
        ledger: process.env.RESOURCE_FACTS_LEDGER,
        policy: process.env.RESOURCE_FACTS_POLICY,
      };
      process.env.ELANOUS_STATE_DIR = stateDir;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
      process.env.RESOURCE_FACTS_POLICY = policyFile;
      resetRoomViewMemory();
      resetResourceFactsCache();

      try {
        const t0 = new Date('2026-12-25T10:00:00.000Z');
        const minDisk = liveHostSpreadPolicy().minDiskFreeMb;
        recordWorldEvents([
          {
            event: 'world-actor', at: t0.toISOString(), by: 'GUARDIAN',
            actor: {
              id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1',
              meta: {
                roles: ['gate', 'test', 'hand', 'review'],
                health: 'healthy', registryState: 'active', registryHealth: 'ready',
                diskFreeMb: minDisk, factsAt: t0.toISOString(), load1: 0.5, ncpu: 10, loadAt: t0.toISOString(),
                readiness: { verdict: 'ready', hqGeneration: 1, checkedAt: t0.toISOString() },
              },
            },
          },
          {
            event: 'world-actor', at: t0.toISOString(), by: 'GUARDIAN',
            actor: {
              id: 'host:retired-box', kind: 'host', mode: 'owner', registered: true, host: 'retired-box',
              meta: { roles: ['gate'], health: 'healthy', registryState: 'retired', registryHealth: 'retired' },
            },
          },
        ], ledgerPath);

        const probe = (host: string): HostProbe => ({ host, reachable: true, load1: 0.5, ncpu: 10, diskFreeMb: minDisk });
        const hqOwn = () => 1;
        const hqSeen = () => 1;

        // Baseline read writes cache file atomically; re-reading unchanged values does not rewrite it.
        const baseline = resourceFacts({ ledgerPath, policyFile, now: t0, fresh: true });
        assert.equal(baseline.registryRead, true, 'baseline ledger is readable');
        assert.equal(pickHost('pregate', { probe, leaseFull: new Set(), facts: baseline, hqOwn, hqSeen }).host, 'msb1');
        const cacheFile = worldActorsCachePath(stateDir);
        const mtimeBefore = statSync(cacheFile).mtimeMs;
        resourceFacts({ ledgerPath, policyFile, now: new Date(t0.getTime() + 60_000), fresh: true });
        assert.equal(statSync(cacheFile).mtimeMs, mtimeBefore, 'unchanged values do not rewrite cache file');
        ctx.recorder.event('baseline-cached', { cacheFile });

        // U1: newer unknown observation line is isolated without discarding the ledger.
        appendFileSync(ledgerPath, `${JSON.stringify({ event: 'brain-observed', at: t0.toISOString(), by: 'brain-door', host: 'msb1', provider: 'agy', fact: 'a-later-build-fact' })}\n`);
        resetRoomViewMemory();
        resetResourceFactsCache();
        assert.equal(resourceFacts({ ledgerPath, policyFile, now: t0, fresh: true }).registryRead, true, 'unknown observation line is isolated');

        // C1: corrupt the actual ledger file; within 1 hour (25 min), allocation uses last-known-good and reports age.
        writeFileSync(ledgerPath, '{"event":"world-actor", broken\n\u0000\n');
        resetRoomViewMemory();
        resetResourceFactsCache();
        const t25 = new Date(t0.getTime() + 25 * 60_000);
        const facts25 = resourceFacts({ ledgerPath, policyFile, now: t25 });
        const pick25 = pickHost('pregate', { probe, leaseFull: new Set(), facts: facts25, hqOwn, hqSeen });
        const list25 = hostsFor('pregate', { probe, facts: facts25, hqOwn, hqSeen });
        assert.equal(facts25.fallbackAgeMin, 25, 'fallback age in minutes is recorded');
        assert.ok(facts25.warnings.some(w => w.includes('25 min ago')), `warnings report age: ${JSON.stringify(facts25.warnings)}`);
        assert.equal(pick25.host, 'msb1', 'allocation continues with cached host within 1 hour');
        assert.ok(pick25.why.includes('25 min ago'), `pickHost why reports age: ${pick25.why}`);
        assert.deepEqual(list25, ['msb1'], 'hostsFor returns cached active host and excludes retired-box');
        ctx.recorder.event('c1-fallback-25m', { host: pick25.host, ageMin: facts25.fallbackAgeMin, why: pick25.why });

        // E1: a separate child process reads the same persisted cache file.
        const childScript = `
          import { resourceFacts } from './src/kit/resource-facts/facts.js';
          const f = resourceFacts({ ledgerPath: ${JSON.stringify(ledgerPath)}, policyFile: ${JSON.stringify(policyFile)}, now: new Date(${JSON.stringify(t25.toISOString())}) });
          console.log(JSON.stringify({ registryRead: f.registryRead, fallbackAgeMin: f.fallbackAgeMin, hosts: f.hosts.map(h => h.host) }));
        `;
        const child = spawnSync(process.execPath, ['-e', childScript], {
          cwd: process.cwd(),
          env: { ...process.env, ELANOUS_STATE_DIR: stateDir, ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_LEDGER: ledgerPath, RESOURCE_FACTS_POLICY: policyFile },
          encoding: 'utf8',
          timeout: 15_000,
        });
        assert.equal(child.status, 0, `child process failed: ${child.stderr}`);
        const childOut = JSON.parse(child.stdout.trim()) as { registryRead: boolean; fallbackAgeMin: number; hosts: string[] };
        assert.equal(childOut.registryRead, true);
        assert.equal(childOut.fallbackAgeMin, 25);
        assert.ok(childOut.hosts.includes('msb1'));
        ctx.recorder.event('e1-cross-process', childOut);

        // C3: power-off, deletion, emptying, and server-purchase operations never receive cached values.
        const noFallback = resourceFacts({ ledgerPath, policyFile, now: t25, allowFallback: false });
        assert.equal(noFallback.registryRead, false, 'allowFallback:false never uses cached ledger');
        assert.equal(noFallback.fallbackAgeMin, undefined);
        assert.ok(noFallback.hosts.every(h => h.health === 'unknown'));

        const catalogDir = join(ctx.universeRoot, 'catalog');
        mkdirSync(catalogDir, { recursive: true });
        const discovered = discoverCatalog(catalogDir, t25, { worldFacts: { ledgerPath, policyFile } });
        assert.deepEqual(discovered.hosts, []);
        assert.equal(discovered.failed[0]?.why, 'unmeasured: world ledger unreadable');
        assert.deepEqual(loadCatalog(catalogDir, { ledgerPath, policyFile, now: t25 }), []);
        assert.deepEqual(burstPoolHosts(), []);
        const onboarded = await onboardHost(join(ctx.universeRoot, 'onboard'), undefined, { requester: 'SIM', reason: 'buy' }, { registryLedgerPath: ledgerPath, policyFile });
        assert.equal(onboarded.outcome, 'incident', 'onboard refuses without live ledger');
        ctx.recorder.event('c3-no-fallback', { noFallbackRead: noFallback.registryRead, onboardOutcome: onboarded.outcome });

        // C2: 61-minute-old cache and absent history permit no server selection.
        resetResourceFactsCache();
        const t61 = new Date(t0.getTime() + 61 * 60_000);
        const facts61 = resourceFacts({ ledgerPath, policyFile, now: t61 });
        const pick61 = pickHost('pregate', { probe, leaseFull: new Set(), facts: facts61, hqOwn, hqSeen });
        assert.equal(facts61.registryRead, false, '61-min-old cache is rejected');
        assert.equal(facts61.fallbackAgeMin, undefined);
        assert.equal(pick61.host, null, 'no server selected at 61 min');
        assert.deepEqual(hostsFor('pregate', { probe, facts: facts61, hqOwn, hqSeen }), []);

        const neverReadLedger = join(ctx.universeRoot, 'never-read.jsonl');
        writeFileSync(neverReadLedger, 'corrupt\n');
        const factsAbsent = resourceFacts({ ledgerPath: neverReadLedger, policyFile, now: t25 });
        assert.equal(factsAbsent.registryRead, false, 'absent history permits no selection');
        assert.equal(pickHost('pregate', { probe, leaseFull: new Set(), facts: factsAbsent, hqOwn, hqSeen }).host, null);
        ctx.recorder.event('c2-expired-and-absent', { host61: pick61.host, absentRead: factsAbsent.registryRead });

        // E2: corrupt cache file is treated as absent history.
        writeFileSync(cacheFile, '{corrupt cache');
        resetResourceFactsCache();
        const factsCorruptCache = resourceFacts({ ledgerPath, policyFile, now: t25 });
        assert.equal(factsCorruptCache.registryRead, false);
        assert.equal(pickHost('pregate', { probe, leaseFull: new Set(), facts: factsCorruptCache, hqOwn, hqSeen }).host, null);

        // E3: once ledger is readable again, new values take effect immediately.
        writeFileSync(ledgerPath, '');
        recordWorldEvents([{
          event: 'world-actor', at: t61.toISOString(), by: 'GUARDIAN',
          actor: {
            id: 'host:minim5', kind: 'host', mode: 'owner', registered: true, host: 'minim5',
            meta: {
              roles: ['gate', 'test'], health: 'healthy', registryState: 'active', registryHealth: 'ready',
              diskFreeMb: minDisk, factsAt: t61.toISOString(), load1: 0.2, ncpu: 10, loadAt: t61.toISOString(),
              readiness: { verdict: 'ready', hqGeneration: 1, checkedAt: t61.toISOString() },
            },
          },
        }], ledgerPath);
        resetRoomViewMemory();
        resetResourceFactsCache();
        const recovered = resourceFacts({ ledgerPath, policyFile, now: t61, fresh: true });
        assert.equal(recovered.registryRead, true);
        assert.equal(recovered.fallbackAgeMin, undefined);
        assert.equal(pickHost('pregate', { probe, leaseFull: new Set(), facts: recovered, hqOwn, hqSeen }).host, 'minim5');
        ctx.recorder.event('e3-recovered', { host: 'minim5' });

        return { ok: true };
      } finally {
        if (saved.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.state;
        if (saved.source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = saved.source;
        if (saved.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved.ledger;
        if (saved.policy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = saved.policy;
        resetRoomViewMemory();
        resetResourceFactsCache();
      }
    },
  },
];
