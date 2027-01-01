import { closeRatchetIncident } from '../../../land-graph/train/main-red-state.js';
import { checkMainWebBuild } from '../../../land-graph/train/main-web-build.js';
import { expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRailProjection } from '../../../kit/stage-ledger/rail-live.js';
import { decisions, inspectLanding } from '../../../loops/rail-landing.js';
import * as policy from '../../../loops/rail-landing-policy.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { mainCheck, scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

test('C1 continuous ops arrivals reach a decision at the batch deadline', async () => {
  const s = scene();
  const p = landingPolicy();
  s.land(0);
  s.land(p.spacing_min - 1);
  expect(await s.tick(p.spacing_min - 1)).toBe(0);
  expect(await s.tick(p.spacing_min)).toBe(1);
  expect(s.decisions()).toEqual(['auto']);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

test('C1 divergent local main does not hide the fetched operations head', async () => {
  const s = scene();
  s.land(0);
  const local = s.main();
  s.rewind(s.info.commit);
  s.land(1);
  const remote = s.main();
  s.rewind(local);
  expect(s.facts()).toMatchObject({ 'rail.mainSha': remote, 'rail.opsAhead': true, 'rail.installPending': true });
  await s.tick(1 + landingPolicy().spacing_min, { beforeFetch: () => s.rewind(remote) });
  expect(s.calls.map(c => c.sha)).toEqual([remote]);
}, 60000);

for (const choice of ['approve', 'timeout']) test('C1 risky install after council ' + choice, async () => {
  const s = scene();
  s.land(0, 'src/auth/access.ts');
  const p = landingPolicy();
  await s.tick(p.spacing_min);
  expect(s.calls).toEqual([]);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card).toBeDefined();
  if (choice === 'approve') s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: p.owner, delegation: 'simulation' }, 'read src/auth/access.ts');
  await s.tick(p.spacing_min + p.council.deadline_min);
  // A security file never installs on silence (RAIL-SECURITY-CARD-ASKS-AGAIN).
  expect(s.decisions()).toEqual(choice === 'approve' ? ['council-approve'] : []);
  expect(s.calls.map(c => c.sha)).toEqual(choice === 'approve' ? [s.main()] : []);
}, 60000);

// 12-20 15:22Z ~ 12-22: every install started a new base, so no decision ever matched it and 45 rail runs refused.
for (const ledger of ['missing', 'wrong base']) test('RAIL-DECIDES-AT-RUN · ' + ledger + ' decision: the running rail records auto for a safe range and installs', async () => {
  const s = scene(0, false);
  s.land(0);
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  const pair = s.main() + '..' + s.main();
  if (ledger === 'wrong base') writeFileSync(decisions(s.dir), JSON.stringify({ pair, batch: pair, decision: 'auto' }) + '\n');
  const checked = s.main();
  mainCheck(s.dir, 'green', checked);
  s.land(1); // an unverified tip waits for its own check
  await s.tick(119, { regular: true });
  expect(s.calls.map(c => c.sha)).toEqual([checked]);
  expect(s.decisions().at(-1)).toBe('auto');
}, 60000);

for (const check of ['absent', 'red', 'installed', 'unmeasured']) test('RAIL-DECIDES-AT-RUN · ' + check + ' main check: refused with the missing evidence and its writer named', async () => {
  const s = scene(0, false);
  s.land(0);
  if (check !== 'absent') mainCheck(s.dir, check === 'red' ? 'red' : 'green', check === 'red' ? s.main() : s.info.commit);
  // The real writer: a merged repair closes the incident as green without measuring its commit.
  if (check === 'unmeasured') { mainCheck(s.dir, 'red', s.main()); expect(closeRatchetIncident(s.dir, 7, s.main())).toBe(true); }
  await s.tick(119, { regular: true });
  expect(s.results).toEqual([78]);
  expect(s.calls).toEqual([]);
  expect(s.fires()[0]?.error).toContain('no GREEN main check (the main verifier in `eln land train serve`');
}, 60000);

// A decision rail-on-condition or a council recorded itself.
const recorded = (s: ReturnType<typeof scene>, sha: string, decision: string) => {
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  appendFileSync(decisions(s.dir), JSON.stringify({ ...inspectLanding(join(s.dir, 'repo.git'), s.info.commit, sha), decision }) + '\n');
};
for (const decision of ['auto', 'council-approve']) test('RAIL-RECORDED-NEEDS-GREEN · ' + decision + ': no install before a check, then only the checked part', async () => {
  const s = scene(0, false);
  s.land(0);
  const checked = s.main();
  s.land(1);
  recorded(s, s.main(), decision);
  await s.tick(119, { regular: true });
  expect(s.results).toEqual([78]);
  expect(s.fires()[0]?.error).toContain('no GREEN main check');
  mainCheck(s.dir, 'green', checked);
  await s.tick(239, { regular: true });
  expect(s.calls.map(c => c.sha)).toEqual([checked]);
}, 60000);

test('RAIL-RECORDED-NEEDS-GREEN · a decided commit older than the check is installed as decided', async () => {
  const s = scene(0, false);
  s.land(0);
  const decided = s.main();
  mainCheck(s.dir, 'green', decided);
  recorded(s, decided, 'auto');
  s.land(1, 'src/auth/access.ts');
  mainCheck(s.dir, 'green', s.main());
  await s.tick(119, { regular: true });
  expect(s.calls.map(c => c.sha)).toEqual([decided]);
}, 60000);

// 12-24 a6d7b81075d5: approved 21 s after it landed, never measured, installed 15 minutes later because a newer commit was GREEN by then.
for (const part of ['a measured part', 'nothing measured']) test('RAIL-APPROVAL-IS-NOT-A-CHECK · a6d7b81075d5 · ' + part + ': the approved commit itself is not installed', async () => {
  const s = scene(0, false);
  s.land(0);
  const good = s.main();
  if (part === 'a measured part') mainCheck(s.dir, 'green', good);
  s.land(1);
  recorded(s, s.main(), 'auto');
  s.land(2, 'src/auth/access.ts');
  mainCheck(s.dir, 'green', s.main());
  await s.tick(119, { regular: true });
  expect(s.calls.map(c => c.sha)).toEqual(part === 'a measured part' ? [good] : []);
}, 60000);

// 12-23 51d47879: approved, measured RED, repaired by the next commit. The repaired GREEN commit goes, not the approved one.
test('RAIL-APPROVAL-IS-NOT-A-CHECK · 51d47879: an approved commit that was RED gives way to the repaired one', async () => {
  const s = scene(0, false);
  s.land(0);
  recorded(s, s.main(), 'auto');
  mainCheck(s.dir, 'red', s.main());
  s.land(1);
  mainCheck(s.dir, 'green', s.main());
  await s.tick(119, { regular: true });
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

test('RAIL-APPROVAL-IS-NOT-A-CHECK · an unmeasured tip gets no approval; its check brings one', async () => {
  const s = scene(0, false);
  s.land(0);
  await s.tick(landingPolicy().spacing_min + 1);
  expect(s.decisions()).toEqual([]);
  mainCheck(s.dir, 'green', s.main());
  await s.tick(landingPolicy().spacing_min + 3);
  expect(s.decisions()).toEqual(['auto']);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

for (const decision of ['auto', 'council-approve']) test('RAIL-RECORDED-NEEDS-GREEN · ' + decision + ': the checked part is installed only with the risks that were decided', async () => {
  const s = scene(0, false);
  s.land(0, 'src/auth/access.ts');
  const checked = s.main(), before = s.info.commit;
  s.land(1);
  const range = inspectLanding(join(s.dir, 'repo.git'), before, s.main());
  expect(range.risks).not.toEqual([]);
  recorded(s, s.main(), decision);
  mainCheck(s.dir, 'green', checked);
  await s.tick(119, { regular: true });
  expect(s.calls.map(c => c.sha)).toEqual(decision === 'auto' ? [] : [checked]);
}, 60000);

for (const decision of ['auto', 'council-approve']) test('RAIL-RECORDED-NEEDS-GREEN · ' + decision + ': a checked part whose risk was undone later is not installed', async () => {
  const s = scene(0, false), access = 'src/store/migrations/0001.sql'; // a security file stays a question even when undone
  s.land(0, access);
  s.info.commit = s.main();
  s.land(1, access);
  const checked = s.main();
  s.land(0, access); // the same content as installed: the whole range has no risk, the checked part has one
  s.land(2);
  expect(inspectLanding(join(s.dir, 'repo.git'), s.info.commit, s.main()).risks).toEqual([]);
  recorded(s, s.main(), decision);
  mainCheck(s.dir, 'green', checked);
  await s.tick(119, { regular: true });
  expect(s.calls).toEqual([]);
}, 60000);

for (const [range, path] of [['risky', 'src/auth/access.ts'], ['docs-only', 'docs/note.md']] as const) test('RAIL-DECIDES-AT-RUN · a ' + range + ' range without a decision is not installed', async () => {
  const s = scene(0, false);
  s.land(0, path);
  mainCheck(s.dir, 'green', s.main());
  await s.tick(119, { regular: true });
  expect(s.calls).toEqual([]);
  expect(s.decisions()).toEqual([]);
}, 60000);

for (const fault of ['unreadable', 'malformed', 'landing policy', 'security policy', 'git diff']) test('C2 E2 dormant writer · ' + fault, async () => {
  const s = scene();
  s.land(0);
  const path = decisions(s.dir);
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  if (fault === 'unreadable') mkdirSync(path);
  if (fault === 'malformed') writeFileSync(path, '{');
  const measured = ['landing policy', 'security policy', 'git diff'].includes(fault);
  if (measured) {
    const range = s.info.commit + '..' + s.main();
    writeFileSync(path, JSON.stringify({ pair: range, batch: range, decision: 'auto' }));
  }
  const p = landingPolicy();
  const stub = fault.endsWith('policy') ? spyOn(policy, 'landingPolicy').mockImplementation(() => {
    if (fault === 'landing policy') throw new Error('Unreadable landing policy');
    return { ...p, risky: { ...p.risky, security4: 'missing-security-policy.yaml' } };
  }) : undefined;
  try {
    if (fault === 'git diff') {
      expect(runGitCommand(join(s.dir, 'repo.git'), ['config', 'diff.orderFile', 'missing-order-file']).status).toBe(0);
    }
    await s.tick(119, { regular: true });
    await s.tick(134, { regular: true });
  } finally { stub?.mockRestore(); }
  expect(s.results).toEqual([78, 78]);
  expect(s.calls).toEqual([]);
  expect(liveRailProjection({}, s.dir).lastByKind.rail).toMatchObject({
    outcome: 'refused', target: s.main(), detail: expect.stringContaining(
      fault === 'security policy' || fault === 'git diff' ? 'LandingDecisionRefusal: unmeasured rejection hold'
        : measured ? 'LandingDecisionRefusal: unmeasured landing range' : 'LandingDecisionRefusal',
    ),
  });
  const store = openMsgStore(defaultMsgStorePath(s.dir));
  try {
    const cards = store.list(landingPolicy().owner);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.kind).toBe('request');
    expect(cards[0]!.body).toContain(s.info.commit + '..' + s.main());
  } finally { store.close(); }
}, 60000);

// RAIL-SKIPS-BROKEN-SCREEN: 12-24 main was GREEN from 23:52 on while its web screen did not build, and the rail could have installed it.
for (const state of ['broken', 'repaired', 'repaired later than the GREEN one']) test('RAIL-SKIPS-BROKEN-SCREEN · ' + state + ': the newest GREEN commit whose screen builds is installed', async () => {
  const s = scene(0, false);
  const screen = (rc: number) => checkMainWebBuild(s.dir, s.main(), { clock: () => new Date(), changed: () => ['apps/pwa/a.tsx'], build: async () => ({ rc, out: 'WEB_BUILD rc=' + rc }) });
  s.land(0);
  const good = s.main();
  mainCheck(s.dir, 'green', good);
  s.land(1); // its screen builds, but main was not measured here: never installed
  expect(await screen(0)).toBe('green');
  s.land(2); // broke the screen; GREEN, because no landing check builds it
  mainCheck(s.dir, 'green', s.main());
  s.land(3);
  expect(await screen(1)).toBe('red');
  if (state !== 'broken') { s.land(4); expect(await screen(0)).toBe('green'); }
  if (state === 'repaired') mainCheck(s.dir, 'green', s.main());
  const wanted = state === 'repaired' ? s.main() : good;
  await s.tick(119, { regular: true });
  expect(s.calls.map(c => c.sha)).toEqual([wanted]);
}, 60000);
