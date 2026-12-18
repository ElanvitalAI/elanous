// TEST-RUN-DESK-ZERO-RUN (OP 12-15 04:5x) — a guardian spot row's declared tags survive its registry row.
//
// S: SPOT-WORK-KINDS-EXPAND (#45979) declares capability:userns on every guardian spot row (policy file `hosts` · note «guardian-spot …»
//    · onboard.register_tags) so e4-evidence ⊕ sim-scene (job-kinds.yaml required_host_tag) run on the spots.
// C: 12-15 04:5x — 10 ready spots, test-run room 26, 101 JUDGE-BUTLER sim-scene ⊕ e4-evidence jobs capability-waited 77 min, 0 ran.
//    resolveFacts read the registry row of the same machine (`host:<h>` · `tags: []` after the onboard «set ready» write) «over» the
//    policy row and replaced the declared tags with nothing (12-13 17:05 the same — closed by a hand tag proposal).
// Q: does a guardian spot row's capability tag reach the desk room, and does the desk then launch a scene on it?
// A: facts → room (the desk's roomWithFacts shape) → dispatchOnce on the real job-kinds.yaml: the scene launches on the spot · a
//    person's policy row keeps the old order (the registry row wins) — the control that the union is only the guardian's rows.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const CAP = 'capability:userns';

/** Pure: the facts of one machine whose policy row says `policyTags` (guardian spot row or a person's) and whose registry row
 *  (`host:<h>` ⊕ a stale `vm:<h>` sibling) carries `registryTags`. */
export function factsFor(host: string, policyTags: readonly string[], registryTags: readonly string[], guardianSpot: boolean, now: Date) {
  const note = guardianSpot ? `guardian-spot spot aws-spot-m7g-2xl-c i-0fixture · $0.2/h · disposable (going-away facts)` : 'OP hand row';
  const row = { id: `host:${host}`, kind: 'host', host, declaredState: 'live', state: 'live', reason: null,
    meta: { health: 'healthy', registryState: 'active', registryHealth: 'ready', tags: [...registryTags] } };
  const stale = { id: `vm:${host}`, kind: 'vm', host, declaredState: 'live', state: 'live', reason: null,
    meta: { registryState: 'active', registryHealth: 'onboarding', tags: [] } };
  const f = resolveFacts({
    actors: [stale, row] as never,
    policy: { hosts: { [host]: { roles: ['gate', 'test', 'hand'], paid: true, paidApproved: true, preemptible: true, health: 'healthy', priority: 40, tags: [...policyTags], note } } } as never,
    tagSchema: loadHostTagSchema(),
    now,
  });
  return f.hosts.find((h) => h.host === host) ?? null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TEST-RUN-DESK-ZERO-RUN',
    title: 'A guardian spot row keeps capability:userns over its registry row and the desk launches a sim-scene on it',
    async run(ctx) {
      const now = new Date(Date.UTC(2026, 11, 14, 19, 50, 0));
      const nowMs = now.getTime();
      const kinds = parseJobKinds(readFileSync(join(REPO_ROOT, 'graphs/policies/job-kinds.yaml'), 'utf8'));
      for (const kind of ['sim-scene', 'e4-evidence']) {
        if (kinds.kinds.get(kind)?.requiredHostTag !== CAP) return fail('kind-tag', `${kind} must require capability:userns`);
      }

      const root = join(ctx.universeRoot, `desk-${ctx.engine}`);
      mkdirSync(root, { recursive: true });
      const hq = { host: 'minim5', free: 2, tags: ['role:gate', 'role:test'] };
      for (const registryTags of [[], ['cloud:aws', 'cloud-name:elanous-spot-fixture']]) {
        const shape = registryTags.length ? 'cloud' : 'empty';
        ctx.recorder.step(`guardian-spot-${shape}-registry`);
        const spot = factsFor('spot-aws-fixture', [CAP, 'billing:spot'], registryTags, true, now);
        if (!spot) return fail('spot-missing', 'the ready spot left the facts');
        for (const tag of ['capability:userns', 'billing:spot', ...registryTags]) {
          if (!spot.tags?.includes(tag)) return fail('spot-tag-lost', `${shape} registry: missing ${tag}`);
        }

        const store = fileDeskStore(join(root, `gate-desk-${shape}`), () => nowMs);
        const scene = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER',
          params: { world: 'supervisors', scene: 'GOAL-FIXTURE-PROOF', pr: '1', head: 'a'.repeat(40), cell: 'FIXTURE', version: '0.4.16' } }, nowMs);
        const evidence = submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER',
          params: { cell: 'FIXTURE', build: 'a'.repeat(40), version: '0.4.16' } }, nowMs);
        let pid = 4242;
        const report = dispatchOnce(store, kinds, { nowMs, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, launch: () => pid++,
          room: () => [hq, { host: spot.host, free: 2, tags: spot.tags }] });
        if (report.capabilityWaiting?.length) return fail('capability-wait', JSON.stringify(report.capabilityWaiting));
        for (const { job } of [scene, evidence]) {
          if (report.launched.find(l => l.key === job.key)?.host !== 'spot-aws-fixture') {
            return fail('spot-launch', `${shape} registry: expected ${job.kind} on spot, got ${JSON.stringify(report.launched)}`);
          }
        }
      }

      ctx.recorder.step('person-row-registry-wins');
      const person = factsFor('owned-fixture', [CAP, 'role:release-host'], ['os:linux'], false, now);
      if (!person) return fail('person-missing', 'the owned host left the facts');
      if (person.tags?.includes(CAP) || person.tags?.includes('role:release-host') || !person.tags?.includes('os:linux')) {
        return fail('person-row-union', `a person's policy row must not widen its registry row: [${(person.tags ?? []).join(',')}]`);
      }
      const store2 = fileDeskStore(join(root, 'gate-desk-person'), () => nowMs);
      const control = submit(store2, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER',
        params: { world: 'supervisors', scene: 'GOAL-FIXTURE-PROOF', pr: '2', head: 'b'.repeat(40), cell: 'FIXTURE', version: '0.4.16' } }, nowMs);
      const report2 = dispatchOnce(store2, kinds, { nowMs, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, launch: () => 4243,
        room: () => [{ host: person.host, free: 2, tags: person.tags }] });
      if (report2.launched.length || report2.capabilityWaiting?.[0]?.key !== control.job.key) return fail('person-row-capability', `expected a capability-wait · launched ${JSON.stringify(report2.launched)}`);
      return { ok: true };
    },
  },
];
