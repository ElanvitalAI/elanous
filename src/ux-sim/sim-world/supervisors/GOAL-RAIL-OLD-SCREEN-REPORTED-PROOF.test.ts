import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { DESIRED_FILENAME, pinDesiredSha, readDesiredRecord } from '../../../kit/stage-ledger/rail-desired.js';
import { entryLine, projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';

const OLD = '1'.repeat(40), NEW = '2'.repeat(40);
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

/** One real rail over the real per-host install steps; only the commands on the hosts are scripted. */
async function rail(screens: Record<string, string>) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'rail-screen-'));
  cleanup.push(() => rmSync(stateRoot, { recursive: true, force: true }));
  const railDir = join(stateRoot, 'rail');
  pinDesiredSha({ railDir, sha: OLD, by: 'OP' });
  const out: string[] = [], errs: string[] = [], alarms: { key: string; owner: string; detail: string }[] = [];
  const install = createRailInstallDevice('hq', undefined, {
    origin: async () => 'https://example.invalid/repo.git',
    async run(host, argv) {
      if (argv[0] === 'eln') return `elanous ${NEW}`;
      if (argv.includes('rev-parse') && argv.includes('HEAD')) return NEW;
      if (argv[0] === 'cat') { if (!screens[host]) throw new Error('no marker'); return screens[host]!; }
      return '';
    },
  });
  const facts = resolveFacts({ policy: null, actors: ['hq', 'worker-a', 'worker-b'].map(host => ({
    id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
    meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
  const rc = await railLedgerRun([], {
    stateRoot, host: 'hq', env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:screen' },
    out: line => out.push(line), err: line => errs.push(line), railAllowed: () => true, readWorldFacts: () => facts,
    installHost: install, observeHostFailure: () => {}, raiseIncident: i => { alarms.push(i); return 'raised'; },
    spawn() { throw new Error('world-host rail invoked a shell wrapper'); },
  }, { worldHosts: true, railDir, pin: NEW, rollbackOnFail: true });
  const entry = projectRail(readRailRows(stateRoot)).entries.filter(e => e.kind === 'rail').at(-1)!;
  return { rc, out, errs, alarms, entry, desired: readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha };
}
const built = (commit: string) => JSON.stringify({ commit, builtAt: '2026-12-22T04:00:00Z' });

test('a host that installed the build over an old web screen is named in the result and raises one alarm', async () => {
  const r = await rail({ hq: built(NEW), 'worker-a': built(OLD) }); // worker-b has no readable marker
  expect(r.rc).toBe(0); // HQ shows the new screen, and nobody opens the screen of a worker: named, not held
  expect(r.desired).toBe(NEW);
  expect(r.entry.oldScreens).toEqual([{ host: 'worker-a', screenSha: OLD }, { host: 'worker-b', screenSha: null }]);
  expect(entryLine(r.entry)).toContain('화면은 옛 판 worker-a(111111111111), worker-b(모름)');
  expect(r.out.find(l => l.startsWith('worker-a:'))).toContain('화면=111111111111 · 노랑');
  expect(r.out.find(l => l.startsWith('worker-b:'))).toContain('화면=모름 · 노랑');
  expect(r.out.find(l => l.startsWith('hq:'))).toContain('화면=222222222222');
  expect(r.entry.detail).toContain('screens 1/3 current');
  expect(r.entry.detail).toContain('"inFlightChecksLost":"모름"'); // never measured here: said as unknown, not left empty
  expect(r.out.find(l => l.startsWith('hq:'))).not.toContain('노랑');
  expect(r.alarms.map(a => [a.key, a.owner])).toEqual([['rail-old-screen:222222222222', 'RELEASE-ROCKET']]);
  expect(r.errs.join('\n')).toContain('새 웹 화면을 만들지 못했다');
});

test('hosts that built their own screen say nothing', async () => {
  const r = await rail({ hq: built(NEW), 'worker-a': built(NEW), 'worker-b': built(NEW) });
  expect(r.rc).toBe(0);
  expect(r.entry.oldScreens).toBeUndefined();
  expect(r.alarms).toEqual([]);
});
