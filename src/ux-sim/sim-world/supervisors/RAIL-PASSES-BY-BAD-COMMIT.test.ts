import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { join, resolve } from 'node:path';
import { loadOpsRegistry } from '../../../kit/ops-values/reader.js';
import { parse } from 'yaml';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { pullRailForLanding, railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { landingRefusalOwner } from '../../../loops/rail-landing.js';
import { readRailRows } from '../../../kit/stage-ledger/rail.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

// The bare wrapper reads the folder it stands in. This hook, not only the test's own finally, brings the folder back after a time-out.
const startFolder = process.cwd();
afterEach(() => { process.chdir(startFolder); });

test('pass-by policy is registered and defaults to an empty list', () => {
  const policies = resolve(import.meta.dir, '../../../../graphs/policies');
  const registry = loadOpsRegistry(join(policies, 'ops-values.yaml'));
  expect(registry.error).toBeNull();
  expect(registry.reg?.keys.find(rule => rule.pattern === 'rail-install.yaml#pass_by_commits')).toMatchObject({ type: 'string', owner: 'RELEASE-ROCKET' });
  expect(parse(readFileSync(join(policies, 'rail-install.yaml'), 'utf8')).pass_by_commits).toBe('');
});

const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
const repo = (s: ReturnType<typeof scene>) => join(s.dir, 'repo.git');
async function set(s: ReturnType<typeof scene>, value: string, until = 1440) {
  return setOpsValue({ key: 'rail-install.yaml#pass_by_commits', value, by: 'OP', why: 'bad build', untilMs: +at(until) }, { stateRoot: s.dir, now: at(0), commitRepo: repo(s) });
}

test('bad green is passed by before DESIRED and tells the owner once', async () => {
  const s = scene(); s.land(0); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  const desired = join(s.dir, 'rail/DESIRED.json'); mkdirSync(join(s.dir, 'rail'), { recursive: true });
  const original = JSON.stringify({ sha: s.info.commit, gen: 1, prevSha: null, startedAt: at(0).toISOString(), by: 'OP', hosts: 'all' });
  writeFileSync(desired, original);
  await s.tick(60); expect(s.calls).toEqual([]);
  expect(readFileSync(desired, 'utf8')).toBe(original);
  const lines = readRailRows(s.dir).filter(r => String(r.meta?.detail).includes('passed by'));
  expect(lines).toHaveLength(1); expect(lines[0]!.meta!.detail).toContain(bad);
  expect(lines[0]!.meta!.detail).toContain('set by OP'); expect(lines[0]!.meta!.detail).toContain(at(1440).toISOString());
  await railLedgerRun(['true'], { stateRoot: s.dir, env: { ELANOUS_ACTOR: 'OP' }, now: () => at(61), installedCommit: () => s.info.commit, spawn: () => 0, err: () => {} }, { pin: bad, pinRepo: repo(s) });
  const store = openMsgStore(defaultMsgStorePath(s.dir));
  try { expect(store.list(landingRefusalOwner(), 0, 100, { includeAcked: true }).filter(m => m.body.includes(`waiting for ${bad}`))).toHaveLength(1); }
  finally { store.close(); }
}, 60000);

test('pass-by row names the awaited repair', async () => {
  const s = scene(); s.land(0); const bad = s.main(); s.land(1); const repair = s.main();
  expect((await set(s, `${bad}:${repair}`)).ok).toBe(true);
  let installed = false;
  const rc = await railLedgerRun(['true'], { stateRoot: s.dir, env: { ELANOUS_ACTOR: 'OP' }, now: () => at(60), installedCommit: () => s.info.commit, spawn: () => { installed = true; return 0; }, err: () => {} }, { pin: bad, pinRepo: repo(s) });
  expect(rc).toBe(78); expect(installed).toBe(false);
  const rows = readRailRows(s.dir).filter(r => String(r.meta?.detail).includes('passed by'));
  expect(rows).toHaveLength(1);
  expect(rows[0]!.meta!.detail).toContain(`bad ${bad} · repair ${repair}`);
  expect(rows[0]!.meta!.detail).toContain(`waits for repair ${repair}`);
}, 60000);

test('an approved security card and retry cannot install the bad build', async () => {
  const s = scene(); s.land(0, 'src/auth/access.ts'); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  await s.tick(60);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card).toBeDefined();
  await s.tick(74);
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
  await s.tick(75); await s.tick(80);
  expect(s.decisions()).toEqual(['council-approve']);
  expect(s.calls).toEqual([]);
  expect(readRailRows(s.dir).some(r => String(r.meta?.detail).includes('passed by') && String(r.meta?.detail).includes(bad))).toBe(true);
}, 60000);

for (const actor of ['OP', 'DIRECTOR']) test(`rail.now by ${actor} cannot install the bad build`, async () => {
  const s = scene(); const t = 5_256_000;
  s.info.installedAt = at(t).toISOString(); s.land(t + 1); const bad = s.main();
  const written = await setOpsValue({ key: 'rail-install.yaml#pass_by_commits', value: bad, by: 'OP', why: 'bad build', untilMs: +at(t + 1440) }, { stateRoot: s.dir, now: at(t), commitRepo: repo(s) });
  expect(written.ok).toBe(true);
  appendTriggerEvent(triggerEventLedgerPath(s.dir), 'rail.now', { actor, why: 'install now' }, at(t + 2));
  await s.tick(t + 2); await s.tick(t + 4);
  expect(s.calls).toEqual([]);
  expect(readRailRows(s.dir).some(r => String(r.meta?.detail).includes('passed by') && String(r.meta?.detail).includes(bad))).toBe(true);
}, 60000);

test('a high-leverage install also passes by the bad build', async () => {
  const s = scene(); const t = 5_256_000;
  s.info.installedAt = at(t).toISOString();
  mkdirSync(join(s.dir, 'cos/council'), { recursive: true });
  writeFileSync(join(s.dir, 'cos/council/minutes.jsonl'), JSON.stringify({ table: [{ id: 'claim', state: 'red', red: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] }] }) + '\n');
  s.land(t + 1, 'src/loops/trigger-registry.ts'); const bad = s.main();
  const written = await setOpsValue({ key: 'rail-install.yaml#pass_by_commits', value: bad, by: 'OP', why: 'bad build', untilMs: +at(t + 1440) }, { stateRoot: s.dir, now: at(t), commitRepo: repo(s) });
  expect(written.ok).toBe(true);
  await s.tick(t + 30); expect(s.calls).toEqual([]);
  expect(readRailRows(s.dir).some(r => String(r.meta?.detail).includes('passed by') && String(r.meta?.detail).includes(bad))).toBe(true);
}, 60000);

test('an authenticated urgent request cannot install the bad build', async () => {
  const s = scene(); s.land(0); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  expect(await pullRailForLanding(1, { baseRefName: 'main', mergedAt: at(1).toISOString(), mergeCommit: { oid: bad }, labels: [{ name: 'CEO-urgent' }] }, s.dir, {
    stateRoot: s.dir, emit(args) {
      const fields = Object.fromEntries(args.slice(5, -1).map(arg => arg.split(/=(.*)/).slice(0, 2)));
      appendTriggerEvent(triggerEventLedgerPath(s.dir), args[3]!, fields, at(1)); return true;
    },
  })).toBe(true);
  await s.tick(1); await s.tick(3);
  expect(s.calls).toEqual([]);
  expect(readRailRows(s.dir).some(r => String(r.meta?.detail).includes('passed by') && String(r.meta?.detail).includes(bad))).toBe(true);
}, 60000);

test('repair releases the entry without removing it', async () => {
  const s = scene(); s.land(0); const bad = s.main(); s.land(1); const repair = s.main();
  expect((await set(s, `${bad}:${repair}`)).ok).toBe(true);
  await s.tick(60); expect(s.calls.map(c => c.sha)).toEqual([repair]);
  expect(resolveOpsValues(s.dir).rows.find(r => r.key === 'rail-install.yaml#pass_by_commits')?.value).toBe(`${bad}:${repair}`);
}, 60000);

test('the previous measured green newer than installed is chosen', async () => {
  const s = scene(); s.land(0); const clean = s.main(); s.land(1); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  await s.tick(60); expect(s.calls.map(c => c.sha)).toEqual([clean]);
}, 60000);

test('the bare wrapper also chooses the prior measured green', async () => {
  const s = scene(); s.land(0); const clean = s.main(); s.land(1); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  const cwd = process.cwd(), calls: string[] = [];
  try {
    process.chdir(repo(s));
    const rc = await railLedgerRun(['true'], { stateRoot: s.dir, env: { ELANOUS_ACTOR: 'OP' }, now: () => at(60), installedCommit: () => s.info.commit, spawn: (_args, env) => { calls.push(env.RAIL_PINNED_SHA!); return 0; }, err: () => {} });
    expect(rc).toBe(0); expect(calls).toEqual([clean]);
  } finally { process.chdir(cwd); }
}, 60000);

test('only readable commit IDs in the required format are accepted', async () => {
  const s = scene(); s.land(0); const bad = s.main();
  for (const value of ['1234', '0123456789abcdef0123456789abcdef012345678', '1234567890zz', 'abcdefabcdef', `${bad}:abcdefabcdef`, `${bad}::${bad}`]) {
    expect((await set(s, value)).ok).toBe(false);
  }
  expect((await set(s, `${bad.slice(0, 12)}:${bad}`)).ok).toBe(true);
}, 60000);

test('expiry releases the build and 25 hours is refused', async () => {
  const s = scene(); s.land(0); const bad = s.main();
  expect((await set(s, bad, 1500)).ok).toBe(false);
  const deps = { stateRoot: s.dir, now: at(0), commitRepo: repo(s) };
  expect((await setOpsValue({ key: 'rail-install.yaml#pass_by_commits', value: bad, by: 'OP', why: 'bad build' }, deps)).ok).toBe(false);
  expect((await setOpsValue({ key: 'rail-install.yaml#pass_by_commits', value: bad, by: 'OP', why: '', untilMs: +at(30) }, deps)).ok).toBe(false);
  expect((await set(s, bad, 30)).ok).toBe(true);
  await s.tick(60); expect(s.calls.map(c => c.sha)).toEqual([bad]);
}, 60000);

test('an earlier DESIRED pin cannot bypass the list on retry', async () => {
  const s = scene(); s.land(0); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  const dir = join(s.dir, 'rail'); mkdirSync(dir, { recursive: true });
  const desired = join(dir, 'DESIRED.json');
  const original = JSON.stringify({ sha: bad, gen: 1, prevSha: s.info.commit, startedAt: at(0).toISOString(), by: 'OP', hosts: 'all' });
  writeFileSync(desired, original);
  let wrote = false;
  const rc = await railLedgerRun(['true'], { stateRoot: s.dir, env: { ELANOUS_ACTOR: 'OP' }, now: () => at(60), spawn: () => { wrote = true; return 0; }, err: () => {} }, { useDesired: true, pinRepo: repo(s) });
  expect(rc).toBe(78); expect(wrote).toBe(false); expect(readFileSync(desired, 'utf8')).toBe(original);
}, 60000);

test('explicit rollback is allowed when it predates the bad commit', async () => {
  const s = scene(); s.land(0); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  const calls: string[] = [];
  const deps = { stateRoot: s.dir, env: { ELANOUS_ACTOR: 'OP' }, now: () => at(60), installedCommit: () => bad, spawn: (_args: readonly string[], env: Record<string, string | undefined>) => { calls.push(env.RAIL_PINNED_SHA!); return 0; }, err: (e: string) => console.error(e) };
  expect(await railLedgerRun(['true'], deps, { pin: bad, pinRepo: repo(s) })).toBe(78);
  expect(calls).toEqual([]);
  expect(await railLedgerRun(['true'], deps, { pin: s.info.commit, pinRepo: repo(s) })).toBe(0);
  expect(calls).toEqual([s.info.commit]);
}, 60000);

test('an unpinned target is refused before a host write', async () => {
  const s = scene(); s.land(0); const bad = s.main();
  expect((await set(s, bad)).ok).toBe(true);
  let wrote = false;
  const rc = await railLedgerRun(['true'], { stateRoot: s.dir, env: { ELANOUS_ACTOR: 'OP' }, now: () => at(60), spawn: () => { wrote = true; return 0; }, err: () => {} });
  expect(rc).toBe(78); expect(wrote).toBe(false);
  expect(readRailRows(s.dir).some(r => String(r.meta?.detail).includes('not measured'))).toBe(true);
}, 60000);

test('unmeasurable ancestry is refused and recorded', async () => {
  const s = scene(); s.land(0);
  const other = scene(); other.land(1); const missing = other.main();
  const written = await setOpsValue({ key: 'rail-install.yaml#pass_by_commits', value: missing, by: 'OP', why: 'bad build', untilMs: +at(1440) }, { stateRoot: s.dir, now: at(0), commitRepo: repo(other) });
  expect(written.ok).toBe(true);
  await s.tick(60); expect(s.calls).toEqual([]);
  expect(readRailRows(s.dir).some(r => String(r.meta?.detail).includes('not measured'))).toBe(true);
}, 60000);

test('empty list adds no git calls to an explicit pin', async () => {
  const s = scene(); const bin = join(s.dir, 'fake-bin'); mkdirSync(bin);
  const git = join(bin, 'git'), log = join(s.dir, 'git-called');
  writeFileSync(git, `#!/bin/sh\necho called >> '${log}'\nexit 1\n`); chmodSync(git, 0o755);
  const path = process.env.PATH; process.env.PATH = `${bin}:${path}`;
  try {
    let installed = false;
    const rc = await railLedgerRun(['true'], { stateRoot: s.dir, env: { ELANOUS_ACTOR: 'OP' }, now: () => at(60), installedCommit: () => s.info.commit, spawn: () => { installed = true; return 0; }, err: () => {} }, { pin: s.info.commit });
    expect(rc).toBe(0); expect(installed).toBe(true); expect(existsSync(log)).toBe(false);
  } finally { process.env.PATH = path; }
}, 60000);

test('empty list keeps the ordinary install', async () => {
  const s = scene(); s.land(0); const green = s.main();
  expect(readFileSync('graphs/policies/rail-install.yaml', 'utf8')).toContain("pass_by_commits: ''");
  await s.tick(60); expect(s.calls.map(c => c.sha)).toEqual([green]);
}, 60000);
