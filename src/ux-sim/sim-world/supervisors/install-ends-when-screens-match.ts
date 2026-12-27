import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { pinDesiredSha } from '../../../kit/stage-ledger/rail-desired.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario } from '../types.js';

const target = '0d6733515e120d6733515e120d6733515e120d67';
const old = '38df4c215a8638df4c215a8638df4c215a8638df';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-ENDS-WHEN-SCREENS-MATCH',
  title: 'A stale or unreadable screen of HQ leaves the install incomplete; a server that does not answer is only named',
  async run(ctx) {
    const now = JSON.stringify({ commit: target }), before = JSON.stringify({ commit: old });
    // Only the screen people open holds an install: HQ's own. One of another server is named, also when it gives HQ its screen.
    for (const [name, marker, worker, rcWanted, named] of [
      ['stale', before, now, 5, { host: 'hq', screenSha: old }],
      ['unreadable', '', now, 5, { host: 'hq', screenSha: null }],
      ['worker without an answer', now, '', 0, { host: 'worker', screenSha: null }],
      ['worker with an old screen', now, before, 0, { host: 'worker', screenSha: old }],
      ['giver with an old screen', now, before, 0, { host: 'worker', screenSha: old }],
      ['giver without an answer', now, '', 0, { host: 'worker', screenSha: null }],
      ['giver that is a spot, with an old screen', now, before, 0, { host: 'worker', screenSha: old }],
    ] as const) {
      const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
      const railDir = join(root, 'rail'), alarms: string[] = [];
      pinDesiredSha({ railDir, sha: old, by: 'OP' });
      const facts = resolveFacts({ policy: null, actors: ['hq', 'worker'].map(host => ({
        id: `host:${host}`, kind: 'host' as const, host, declaredState: 'on' as const, state: 'on' as const, reason: null,
        meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy', ...(host === 'worker' && name.includes('spot') ? { preemptible: true } : {}) },
      })) });
      const install = createRailInstallDevice('hq', undefined, {
        origin: async () => 'https://example.invalid/repo.git',
        async run(host, argv) {
          if (argv[0] === 'eln') return `elanous ${target}`;
          if (argv.includes('rev-parse') && argv.includes('HEAD')) return target;
          if (argv[0] === 'cat') return host === 'hq' ? marker : worker;
          return '';
        },
      });
      const rc = await railLedgerRun([], { stateRoot: root, host: 'hq', env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'screen sim' },
        out: () => {}, err: () => {}, railAllowed: () => true, readWorldFacts: () => facts, installHost: install, screenFrom: name.startsWith('giver') ? 'worker' : 'none',
        observeHostFailure: () => {}, raiseIncident: i => { alarms.push(i.key); return 'raised'; }, spawn() { throw new Error('unexpected shell'); },
      }, { worldHosts: true, railDir, pin: target, rollbackOnFail: true });
      const row = projectRail(readRailRows(root)).entries.filter(e => e.kind === 'rail').at(-1);
      if (rc !== rcWanted || row?.rc !== rcWanted || row.oldScreens?.length !== 1 || row.oldScreens[0]?.host !== named.host || row.oldScreens[0]?.screenSha !== named.screenSha)
        return { ok: false, diff: `${name}: expected rc=${rcWanted} and ${named.host} marker ${named.screenSha ?? 'unknown'}; got rc=${rc}, row=${JSON.stringify(row)}` };
      // A server that only did not answer is named and nobody is woken; an old screen, or one of HQ that cannot be read, is one alarm.
      const wanted = named.host === 'worker' && named.screenSha === null ? 0 : 1, screens = alarms.filter(key => key.startsWith('rail-old-screen:')).length;
      if (screens !== wanted) return { ok: false, diff: `${name}: expected ${wanted} screen alarm(s), got ${JSON.stringify(alarms)}` };
    }
    return { ok: true };
  },
}];
