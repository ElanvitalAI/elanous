import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { sceneToolsAtPack } from '../../../kit/gate-desk/scene-tool-routing.js';
import { capabilityView, measuredTags } from '../../../kit/host-readiness/capability.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { usernsEvidence } from '../graph/sim-isolation-capability-routing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-E0CCC2E814916F2C3397-REST-REMAINING',
  title: 'Capability waiting answers are not duplicated and live jobs route once',
  async run(ctx) {
    const keys = ['RESOURCE_FACTS_POLICY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_PHASE_OFF', 'ELANOUS_STATE_DIR'] as const;
    const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    try {
      process.env.RESOURCE_FACTS_POLICY = join(ctx.universeRoot, 'facts.json');
      process.env.RESOURCE_FACTS_LEDGER = join(ctx.universeRoot, 'ledger.jsonl');
      process.env.ELANOUS_PHASE_OFF = '1';
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      writeFileSync(process.env.RESOURCE_FACTS_POLICY, '{}');
      const [unsupported, supported] = DEFAULT_HOSTS.filter(host => host.roles.includes('test')).map(host => host.host);
      assert.ok(unsupported && supported && unsupported !== supported);
      recordWorldEvents([unsupported, supported].map(host => ({ event: 'world-actor' as const, at: new Date().toISOString(), by: 'loop:heal/readiness', actor: {
        id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host, owner: 'RES',
        meta: { roles: ['test'], health: 'healthy', registryHealth: 'ready', ...usernsEvidence(host === supported) },
      } })), process.env.RESOURCE_FACTS_LEDGER);
      resetResourceFactsCache();
      const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
      const facts = resourceFacts({ now: new Date() }).hosts;
      const room = (hosts: string[]) => hosts.map(host => {
        const fact = facts.find(f => f.host === host);
        assert.ok(fact, `missing registry fact for ${host}`);
        return { host, free: 1, tags: measuredTags(fact.tags ?? [], capabilityView(fact).capabilities) };
      });
      for (const kind of ['sim-scene', 'e4-evidence', 'pr-facts'] as const) {
        const state = join(ctx.universeRoot, kind);
        const store = fileDeskStore(state);
        const params: Readonly<Record<string, string>> = kind === 'sim-scene' ? { world: 'graph', scene: 'SIM-ISOLATION-CAPABILITY-ROUTING', pr: '1', head: '1111111111111111111111111111111111111111' }
          : kind === 'e4-evidence' ? { cell: 'SIM', build: 'example' } : { pr: '1', head: 'example', old: 'example', policy: 'example' };
        const job = submit(store, kinds, { kind, by: 'SIM', params }, Date.now()).job;
        let launches = 0;
        const dispatch = (hosts: string[]) => dispatchOnce(store, kinds, {
          nowMs: Date.now(), runnerHost: supported, alive: () => true, kill: () => {},
          registryHosts: () => new Set([unsupported, supported]),
          room: lane => lane === 'test-run' ? room(hosts) : [],
          sceneTools: () => sceneToolsAtPack(resolve(import.meta.dir, '../../worlds'), 'graph', 'SIM-ISOLATION-CAPABILITY-ROUTING'),
          launch: () => { launches++; return process.pid; },
        });
        if (kind !== 'pr-facts') {
          for (let i = 0; i < 2; i++) {
            const report = dispatch([unsupported]);
            assert.deepEqual(report.launched, []);
            assert.equal(report.capabilityWaiting?.length, 1);
            assert.equal(report.capabilityWaiting?.[0]?.key, job.key);
            assert.match(report.capabilityWaiting![0]!.why, /capability:userns/);
            const waiting = store.read(job.key);
            assert.equal(waiting?.status, 'queued');
            assert.equal(waiting?.attempt, job.attempt);
            assert.equal(waiting?.infraAttempts, job.infraAttempts);
          }
        }
        const routed = dispatch(kind === 'pr-facts' ? [unsupported] : [unsupported, supported]);
        assert.deepEqual(routed.launched.map(row => row.host), [kind === 'pr-facts' ? unsupported : supported]);
        assert.equal(launches, 1);
        assert.deepEqual(dispatch([unsupported, supported]).launched, []);
        assert.equal(launches, 1);
        ctx.recorder.event('capability-routing.checked', { kind, waitingReports: kind === 'pr-facts' ? 0 : 2, launches });
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
      resetResourceFactsCache();
    }
  },
}];
