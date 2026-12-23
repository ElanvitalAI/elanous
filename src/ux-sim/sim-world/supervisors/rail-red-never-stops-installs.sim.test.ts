// RAIL-RED-NEVER-STOPS-INSTALLS: one RED main check, or one server that cannot take an install, stopped every install (12-23, CEO: no single
// error may stop the whole). The real trigger registry, rail graph and rail command run here; only the hosts are simulated.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { recordGreen, saveIncident } from '../../../land-graph/train/main-red-state.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const start = Date.parse('2026-12-23T00:00:00Z');
const red = (root: string, head: string, min: number, names: string[]) => saveIncident(root, { status: 'red', head,
  checkedAt: new Date(start + min * 60_000).toISOString(), redSince: new Date(start).toISOString(), failingChecks: ['ratchet'], ratchetNames: names });

for (const [name, last, wait, newest] of [
  ['a new RED installs the version before it', ['old test'], 5, false],
  ['a RED known for longer than a repair takes no longer holds the newer version back', ['old test'], 31, true],
  ['a second, new name beside the known one still does', ['old test', 'new test'], 31, false],
] as const) test(name, async () => {
  const s = scene(0, false);
  s.land(0);
  const before = s.main();
  recordGreen(s.dir, before, new Date(start));
  s.land(1);
  red(s.dir, s.main(), 1, ['old test']);
  s.land(2);
  const tip = s.main();
  red(s.dir, tip, 1 + wait, [...last]);
  await s.tick(landingPolicy().spacing_min + 2);
  expect(s.calls.map(c => c.sha)).toEqual([newest ? tip : before]);
}, 60000);

test('a new name after an allowed known RED installs the version right before the new RED', async () => {
  const s = scene(0, false);
  s.land(0);
  recordGreen(s.dir, s.main(), new Date(start));
  s.land(1);
  red(s.dir, s.main(), 1, ['old test']);
  s.land(2);
  const allowed = s.main();
  red(s.dir, allowed, 32, ['old test']);
  s.land(3);
  red(s.dir, s.main(), 34, ['old test', 'new test']);
  await s.tick(landingPolicy().spacing_min + 3);
  expect(s.calls.map(c => c.sha)).toEqual([allowed]);
}, 60000);

test('a RED without names holds, and a name seen before it is new again after it', async () => {
  const s = scene(0, false);
  s.land(0);
  const before = s.main();
  recordGreen(s.dir, before, new Date(start));
  s.land(1);
  red(s.dir, s.main(), 1, ['old test']);
  s.land(2);
  red(s.dir, s.main(), 20, []);
  s.land(3);
  red(s.dir, s.main(), 40, ['old test']);
  await s.tick(landingPolicy().spacing_min + 3);
  expect(s.calls.map(c => c.sha)).toEqual([before]);
}, 60000);

test('a repaired main that is not measured yet still installs the last measured version', async () => {
  const s = scene(0, false);
  s.land(0);
  const before = s.main();
  recordGreen(s.dir, before, new Date(start));
  s.land(1);
  saveIncident(s.dir, { status: 'verify', head: s.main(), mergedAt: new Date(start).toISOString(), failingChecks: ['ratchet'] });
  await s.tick(landingPolicy().spacing_min + 1);
  expect(s.calls.map(c => c.sha)).toEqual([before]);
}, 60000);

test('a named server that cannot take an install is left out; the others are installed; HQ and unknown names still refuse', async () => {
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'rail-out-')); dirs.push(root);
  const rail = async (hosts: string, sick: string) => {
    const facts = resolveFacts({ policy: null, hqHost: 'hq-1', actors: ['hq-1', 'ok-1', 'ok-2', 'sick-1'].map(host => ({ id: 'host:' + host, kind: 'host' as const, host,
      declaredState: 'on' as const, state: 'on' as const, reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: host === sick ? 'unhealthy' : 'healthy' } })) });
    const calls: string[] = [], said: string[] = [];
    const rc = await railLedgerRun([], { stateRoot: root, host: 'hq-1', out: () => {}, err: l => said.push(l), env: { ELANOUS_ACTOR: 'OP' }, railAllowed: () => true,
      readWorldFacts: () => facts, installedCommit: () => null, raiseIncident: () => 'raised', observeHostFailure: () => {},
      installHost: async call => { calls.push(call.host); return { ok: true, installedSha: call.sha }; } },
    { worldHosts: true, hosts, railDir: join(root, 'rail'), pin: 'a'.repeat(40) });
    return { rc, calls: calls.sort(), said: said.join('\n') };
  };
  const out = await rail('ok-1 sick-1 ok-2', 'sick-1');
  expect(out.rc).toBe(0);
  expect(out.calls).toEqual(['ok-1', 'ok-2']);
  expect(out.said).toContain('left out sick-1');
  expect(await rail('hq-1 ok-1', 'hq-1')).toMatchObject({ rc: 2, calls: [] });
  expect(await rail('ok-1 no-such-host', 'sick-1')).toMatchObject({ rc: 2, calls: [] });
}, 60000);
