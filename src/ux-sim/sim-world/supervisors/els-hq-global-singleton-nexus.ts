import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { loadHqSingletonPolicy, NexusHqSingletonStore } from '../../../nexus/hq-singleton-lease.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_YAML = join(REPO, 'graphs/policies/els-hq-global-singleton.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-ELS-HQ-GLOBAL-SINGLETON-NEXUS',
    title: 'Global HQ coordinator singleton via Nexus lease/CAS across remote and grid hosts',
    async run(ctx) {
      const policy = loadHqSingletonPolicy(POLICY_YAML);
      const store = new NexusHqSingletonStore(policy);
      const t0 = 1733011200000 + ctx.seed * 1000;

      const hostA = store.acquire({
        coordinatorId: `hq-a-s${ctx.seed}`,
        hostId: 'node-alpha',
        gridId: 'grid-primary',
        nowMs: t0,
      });
      const hostB = store.acquire({
        coordinatorId: `hq-b-s${ctx.seed}`,
        hostId: 'node-beta',
        gridId: 'grid-remote',
        nowMs: t0 + 5000,
      });

      if (!hostA.ok) {
        return { ok: false, reason: 'initial HQ acquire failed', diff: 'hostA.ok=false' };
      }

      const takeover = store.acquire({
        coordinatorId: `hq-b-s${ctx.seed}`,
        hostId: 'node-beta',
        gridId: 'grid-remote',
        nowMs: hostA.lease.expiresAtMs + 1,
      });

      const oldFenced = !store.verifyFencingToken(hostA.lease.fencingToken, hostA.lease.expiresAtMs + 2).valid;
      const newValid = takeover.ok && store.verifyFencingToken(takeover.lease.fencingToken, hostA.lease.expiresAtMs + 2).valid;

      ctx.recorder.event('nexus.hq.singleton', {
        hostAOk: hostA.ok,
        hostBRefused: !hostB.ok && hostB.reason === 'hq_singleton_held',
        takeoverOk: takeover.ok && takeover.takeover,
        oldFenced,
        newValid,
      });

      const ok = hostA.ok
        && !hostB.ok
        && hostB.reason === 'hq_singleton_held'
        && takeover.ok
        && takeover.takeover
        && takeover.lease.fencingToken > hostA.lease.fencingToken
        && oldFenced
        && newValid;

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'global HQ singleton CAS or fencing invariant failed',
            diff: JSON.stringify({ hostAOk: hostA.ok, hostB, takeover, oldFenced, newValid }),
          };
    },
  },
];
