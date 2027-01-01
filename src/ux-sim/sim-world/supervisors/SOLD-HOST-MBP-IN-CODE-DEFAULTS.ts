import { deepStrictEqual, strictEqual } from 'node:assert';
import { retryHosts } from '../../../cli/land-graph-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { DEFAULT_HOSTS, DEFAULT_WARM_POOL_QUOTAS } from '../../../kit/resource-facts/defaults.js';
import { filterRoutable } from '../../../kit/resource-facts/route.js';
import { RELEASE_TAIL_DEFAULTS, releaseSteps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SOLD-HOST-MBP-IN-CODE-DEFAULTS',
  title: 'Ledger roles control landing retries and release rail even with stale preferences',
  async run({ recorder, universeRoot, seed }) {
    const gate = `fixture-gate-${seed}`;
    const peer = `fixture-hand-${seed}`;
    const hq = `fixture-hq-${seed}`;
    const unknown = 'fixture-absent';
    const at = '2026-12-21T00:00:00Z';
    const clock = { rehearsalAt: at, cutAt: at, publishAt: at };
    const actor = (host: string, role: string, registryState = 'active') => ({
      id: 'host:' + host, host, kind: 'host', declaredState: 'live', state: 'live', reason: null,
      meta: { tags: ['role:' + role], registryState, registryHealth: 'ready', health: 'healthy' },
    });
    try {
      for (const [name, value] of Object.entries({ DEFAULT_HOSTS, DEFAULT_WARM_POOL_QUOTAS, RELEASE_TAIL_DEFAULTS })) {
        const matches = JSON.stringify(value).match(/mbp/giu) ?? [];
        deepStrictEqual(matches, [], `${name}: expected no mbp, observed ${JSON.stringify(matches)} in ${JSON.stringify(value)}`);
      }
      for (const event of ['registered', 'retired', 'unreadable']) {
        const live = event === 'registered';
        const actors = event === 'unreadable' ? null : [
          actor(hq, 'hq', live ? 'active' : 'retired'),
          actor(gate, 'gate', live ? 'active' : 'removed'),
          actor(peer, live ? 'hand' : 'browser'),
        ];
        const facts = resolveFacts({ actors, hqHost: hq, policy: { retryHosts: [unknown, gate] } });
        if (event === 'retired') {
          deepStrictEqual(filterRoutable([gate, `fixture@${gate.toUpperCase()}`], 'tsc', facts), []);
        }
        const retries = retryHosts({ retryHosts: [peer, unknown, gate] }, unknown, facts);
        const rail = releaseSteps('0.4.23', clock, { notesFile: 'notes.md', prepDir: universeRoot }, {
          pregateHosts: [], railFacts: facts, railHosts: [peer, unknown, hq, peer].join(' '),
        }).find(step => step.id === 'rail');
        const defaultRail = releaseSteps('0.4.23', clock, { notesFile: 'notes.md', prepDir: universeRoot }, {
          pregateHosts: [], railFacts: facts,
        }).find(step => step.id === 'rail');
        strictEqual(defaultRail?.host, live ? hq : 'local', `${event}: default rail host`);
        strictEqual(defaultRail?.cmd?.endsWith(`hosts=${live ? hq : 'local'} --json`), true,
          `${event}: expected default rail hosts=${live ? hq : 'local'}, observed ${defaultRail?.cmd}`);
        recorder.event('host.selection', { event, retries, command: rail?.cmd });
        deepStrictEqual(retries, live ? [gate] : []);
        deepStrictEqual(retryHosts({}, gate, facts), live ? [gate] : []);
        strictEqual(rail?.host, live ? hq : 'local');
        strictEqual(rail?.cmd?.endsWith(live ? `'hosts=${hq} ${peer}' --json` : 'hosts=local --json'), true, rail?.cmd ?? 'Missing rail command');
      }
      const outage = resolveFacts({ actors: null, policy: { hosts: { [gate]: { roles: ['gate'], health: 'healthy' } }, retryHosts: [gate] } });
      deepStrictEqual(retryHosts({ retryHosts: [gate] }, gate, outage), []);
      deepStrictEqual(filterRoutable([gate], 'tsc', outage), []);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
