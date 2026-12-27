import { deepStrictEqual, strictEqual } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retryHosts } from '../../../cli/land-graph-cli.js';
import {
  DEFAULT_HOSTS,
  DEFAULT_RELEASE_PAGES_HOST,
  DEFAULT_RETRY_HOSTS,
  DEFAULT_SEAT_POD_POOL,
  DEFAULT_WARM_POOL_QUOTAS,
  defaultHostLeaseFallback,
} from '../../../kit/resource-facts/defaults.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import { hostPattern, newHostLiterals, registeredHostNames, runHostLiteralsGate } from '../../../../scripts/ratchets/host-literals-new.js';
import type { SimWorldScenario } from '../types.js';

const DEFAULTS_SOURCE = new URL('../../../kit/resource-facts/defaults.ts', import.meta.url);
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

function findGitRoot(start: string): string | null {
  let cur = resolve(start);
  while (true) {
    if (existsSync(join(cur, '.git'))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-SOLD-HOST-MBP-IN-CODE-DEFAULTS',
  title: 'Verify code defaults contain no mbp, host-literals-new passes, and sold-host selection stays intact',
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
      const defaultsSource = readFileSync(DEFAULTS_SOURCE, 'utf8');
      const sourceHasMbp = /mbp/i.test(defaultsSource);
      const leaseFallback = defaultHostLeaseFallback();
      const defaultLists = [
        ...DEFAULT_HOSTS.map(h => h.host),
        ...Object.keys(DEFAULT_WARM_POOL_QUOTAS),
        ...DEFAULT_RETRY_HOSTS,
        DEFAULT_RELEASE_PAGES_HOST,
        DEFAULT_SEAT_POD_POOL,
        ...leaseFallback.alternatives,
        ...leaseFallback.rules.map(r => r.host),
      ];
      const listMbpHits = defaultLists.filter(entry => /mbp/i.test(entry));
      const fallbackFacts = resolveFacts({ actors: null, hqHost: null, policy: {} });
      const fallbackMbpHits = fallbackFacts.hosts.map(h => h.host).filter(host => /mbp/i.test(host));
      recorder.event('resource-facts.defaults', {
        sourceHasMbp,
        listCount: defaultLists.length,
        listMbpHits,
        fallbackMbpHits,
      });
      strictEqual(sourceHasMbp, false, 'resource-facts defaults source must not contain mbp');
      deepStrictEqual(listMbpHits, [], 'code default host lists must not contain mbp');
      deepStrictEqual(fallbackMbpHits, [], 'resolveFacts fallback defaults must not contain mbp');

      for (const event of ['registered', 'retired', 'unreadable'] as const) {
        const live = event === 'registered';
        const actors = event === 'unreadable' ? null : [
          actor(hq, 'hq', live ? 'active' : 'retired'),
          actor(gate, 'gate', live ? 'active' : 'removed'),
          actor(peer, live ? 'hand' : 'browser'),
        ];
        const facts = resolveFacts({ actors, hqHost: hq, policy: { retryHosts: [unknown, gate] } });
        const retries = retryHosts({ retryHosts: [peer, unknown, gate] }, unknown, facts);
        const rail = releaseSteps('0.4.23', clock, { notesFile: 'notes.md', prepDir: universeRoot }, {
          pregateHosts: [], railFacts: facts, railHosts: [peer, unknown, hq, peer].join(' '),
        }).find(step => step.id === 'rail');
        recorder.event('host.selection', { event, retries, command: rail?.cmd });
        deepStrictEqual(retries, live ? [gate] : []);
        deepStrictEqual(retryHosts({}, gate, facts), live ? [gate] : []);
        strictEqual(rail?.host, live ? hq : 'local');
        strictEqual(rail?.cmd?.endsWith(live ? `'hosts=${hq} ${peer}' --json` : 'hosts=local --json'), true, rail?.cmd ?? 'Missing rail command');
      }

      const defaultHost = DEFAULT_HOSTS[0]!.host;
      const sampleDiff = [
        '+++ b/src/sample-consumer.ts',
        '@@ -1,0 +1,2 @@',
        `+const badHost = '${defaultHost}';`,
        '+// comment about minim5 is exempt',
      ].join('\n');
      const offenders = newHostLiterals(sampleDiff, hostPattern());
      strictEqual(offenders.length, 1, 'newHostLiterals must flag non-exempt host literal');
      const mbpDiff = [
        '+++ b/src/sample-consumer.ts',
        '@@ -1,0 +1,1 @@',
        "+const soldHost = 'mbp';",
      ].join('\n');
      const mbpOffenders = newHostLiterals(mbpDiff, hostPattern(['mbp', ...registeredHostNames()]));
      strictEqual(mbpOffenders.length, 1, 'newHostLiterals must flag added mbp host literal');

      const gitRoot = process.env.ELANOUS_REPO_ROOT ?? findGitRoot(process.cwd()) ?? findGitRoot(REPO_ROOT) ?? REPO_ROOT;
      const ratchetMessages: string[] = [];
      const ratchetStatus = runHostLiteralsGate({
        cwd: gitRoot,
        log: message => ratchetMessages.push(message),
      });
      recorder.event('ratchet.host-literals-new', {
        status: ratchetStatus,
        output: ratchetMessages.join('\n').slice(-500),
      });
      strictEqual(ratchetStatus, 0, ratchetMessages.join('\n') || 'host-literals-new failed');

      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
