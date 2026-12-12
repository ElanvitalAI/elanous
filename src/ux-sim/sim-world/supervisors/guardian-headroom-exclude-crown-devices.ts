import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, planGuardian, runGuardian, type GuardianView } from '../../../guardian-agent/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { guardianPolicyDefaults } from '../../../kit/guardian-pulse/hardening.js';
import { liveHandScaleHosts } from '../../../kit/hand-pool-scale/live.js';
import { liveReservations } from '../../../kit/resource-facts/availability.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import type { CloudHostSnapshot } from '../../../fleet/cloud-host-inventory.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-HEADROOM-EXCLUDE-CROWN-DEVICES',
  title: 'Guardian proposals use ready ledger hands and confirm cloud workers with provider inventory',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const previousDir = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot, 'flag');
    try {
      const ledgerPath = join(ctx.universeRoot, 'world.jsonl');
      const reservation = liveReservations().find(r => r.device === 'capture' && r.expiresAt === null);
      if (!reservation) return { ok: false, diff: 'capture device reservation missing' };
      const now = new Date(reservation.startsAt + Math.floor(ctx.random() * 60_000));
      const crown = reservation.host;
      const schema = loadHostTagSchema();
      const spotPrefix = Object.entries(schema.reconcile.providerHostPrefixes).find(([, p]) => p === 'aws')?.[0];
      if (!spotPrefix) return { ok: false, diff: 'AWS cloud host prefix missing' };
      const namePrefix = schema.reconcile.namePrefixes[0] ?? '';
      const ready = 'scene-local-ready';
      const live = `${spotPrefix}scene-live`;
      const reclaimed = `${spotPrefix}scene-reclaimed`;
      const missing = `${spotPrefix}scene-missing`;
      const roleless = 'scene-roleless';
      const onboarding = 'scene-onboarding';
      const retired = 'scene-retired';
      const excluded = [crown, reclaimed, missing, roleless, onboarding, retired];
      for (const host of [ready, live, ...excluded]) {
        const result = writeHost({
          op: 'add', host, by: 'loop:guardian', reason: 'scale proposal scene',
          addTags: host === roleless ? [] : ['role:hand'],
          health: host === onboarding ? 'onboarding' : 'ready',
        }, { now, schema, ledgerPath });
        if (result.result !== 'applied') return { ok: false, diff: result.why };
      }
      if (writeHost({ op: 'retire', host: retired, by: 'loop:guardian', reason: 'scene retirement' }, { now, schema, ledgerPath }).result !== 'applied') {
        return { ok: false, diff: 'retirement fixture failed' };
      }
      const inventory: CloudHostSnapshot = {
        providers: [{ provider: 'aws', status: 'measured' }, { provider: 'gcp', status: 'unavailable' }],
        hosts: [live, reclaimed].map(host => ({
          id: `id-${host}`, name: `${namePrefix}${host}`, provider: 'aws',
          state: host === live ? 'running' : 'terminated', protected: null,
        })),
      };
      const policy = guardianPolicyDefaults();
      const view: GuardianView = {
        now, policy, ready: { total: 2 * policy.scaleRatio, p0: 0 }, hands: [],
        probes: [...excluded, live, ready].map(host => ({ host, reachable: true, ncpu: 1, load1: host === ready ? policy.scaleHeadroom / 2 : 0 })),
        procs: new Map(), registry: new Map(),
        handScaleHosts: () => liveHandScaleHosts(now, { ledgerPath, inventory: () => inventory }),
      };
      const posts: string[] = [];
      const memory = fileMemory(ctx.universeRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      memory.setLevel('live', GUARDIAN_SUPERVISOR, 'scene fixture', now);
      runGuardian(view, {
        memory, kill: () => ({ killed: [], skipped: [] }), audit: () => {}, writeRoute: () => {},
        post(key, _to, body) { if (key.startsWith('scale-up:')) posts.push(body); return 1; },
      }, new Set(['scale']));
      const plan = planGuardian(view);
      const unavailable = planGuardian({ ...view, handScaleHosts: () => liveHandScaleHosts(now, { ledgerPath, inventory: () => null }) });
      const noDemand = planGuardian({ ...view, ready: { total: 0, p0: 0 }, handScaleHosts: () => { throw new Error('unexpected inventory read'); } });
      ctx.recorder.event('guardian-scale-headroom', { posts, plan: plan.scaleUp, unavailable: unavailable.scaleUp, noDemand: noDemand.scaleUp });
      if (posts.length !== 1 || !posts[0]!.includes(`${live}, ${ready}`) || excluded.some(host => posts[0]!.includes(host))) {
        return { ok: false, reason: 'proposal included an ineligible host or lost a ready hand', diff: JSON.stringify(posts) };
      }
      if (unavailable.scaleUp?.hosts.join(',') !== `${ready},${ready}` || noDemand.scaleUp !== null || noDemand.route.host !== plan.route.host) {
        return { ok: false, reason: 'local supply or existing routing behavior changed', diff: JSON.stringify({ unavailable, noDemand }) };
      }
      return { ok: true };
    } finally {
      if (previousDir) setElanousConfigDir(previousDir, previousSource);
      else resetElanousConfigDir();
    }
  },
}];
