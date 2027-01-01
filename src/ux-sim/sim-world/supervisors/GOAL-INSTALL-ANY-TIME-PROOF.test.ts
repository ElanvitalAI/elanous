// INSTALL-ANY-TIME (CEO 12-23 22:42): the regular install is hourly, a high-leverage repair comes after 30 minutes, an ask or an urgent patch any
// time. The real triggers, the real rail graph and the real `rail run`; git and the ledgers are real files, the servers are played.
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { askedNow, decidedMain, receipts } from '../../../loops/rail-landing.js';
import { releaseStepRunning } from '../../../release-loop/release-graph-exec.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { mainCheck, scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';

// The ledger rows of `rail run` carry the real clock. Scene minutes lie years later, so a row of this run is always «before» the next ask.
const T = 5_256_000;
const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, T + m));
const secret = 'src/exec-requests/store.ts';
/** HQ runs a build that was installed at minute 0. */
function hq(remotes = 0) {
  const s = scene(remotes);
  s.info.installedAt = at(0).toISOString();
  const ask = (m: number, actor = 'OP', more: Record<string, string> = {}) =>
    appendTriggerEvent(triggerEventLedgerPath(s.dir), 'rail.now', { actor, why: 'install now', ...more }, at(m));
  const why = () => readFileSync(receipts(s.dir), 'utf8').trim().split('\n').map(l => JSON.parse(l).dueWhy);
  const canary = (fact: string) => {
    const db = canaryLedger(s.dir);
    try { db.query("INSERT INTO installs VALUES (?, ?, ?, 'probe', 0)").run(s.info.commit, at(0).toISOString(), fact); } finally { db.close(); }
  };
  const council = (red: Record<string, string[]>) => {
    mkdirSync(join(s.dir, 'cos/council'), { recursive: true });
    writeFileSync(join(s.dir, 'cos/council/minutes.jsonl'), JSON.stringify({ table: Object.entries(red).map(([id, r]) => ({ id, state: 'red', red: r })) }) + '\n');
  };
  return { ...s, remotes, land: (m: number, path?: string) => s.land(T + m, path), tick: (m: number, o = {}) => s.tick(T + m, o), ask, why, canary, council };
}

function endedInstall(s: ReturnType<typeof hq>, end = 0) {
  mkdirSync(join(s.dir, 'stage-ledger'), { recursive: true });
  const common = { stage: 'rail', id: 'last', actor: 'OP', path: 'rail', subject: 'hq' };
  writeFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), [
    { ...common, phase: 'request', at: at(-10).toISOString(), reason: 'install', meta: { kind: 'rail', host: 'hq', door: 'test', target: s.info.commit } },
    { ...common, phase: 'result', at: at(end).toISOString(), outcome: 'done', reason: 'rc=0', meta: { rc: 0 } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
}

test('UNNAMED-ASK-KEEPS-THE-SPACING · nine minutes after the install', async () => {
  const s = hq(); endedInstall(s);
  s.land(1); s.ask(9);
  for (const minute of [9, 10, 11]) await s.tick(minute);
  expect(s.calls).toEqual([]);
  const store = openMsgStore(defaultMsgStorePath(s.dir));
  try {
    const messages = store.list('OP').map(m => m.body).filter(body => body.startsWith('🚨 The next install waits'));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('expected_sha');
    expect(messages[0]).toContain(at(60).toISOString());
  } finally { store.close(); }
}, 60_000);

test('UNNAMED-ASK-KEEPS-THE-SPACING · named green commit starts at once', async () => {
  const s = hq(); endedInstall(s); s.land(1); s.ask(9, 'OP', { expected_sha: s.main() });
  await s.tick(9, { regular: true }); // the ask's own run comes before the decision, as in RAIL-ASK-ONE-COMMIT
  for (const minute of [10, 12]) await s.tick(minute);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60_000);

test('UNNAMED-ASK-KEEPS-THE-SPACING · unnamed after 61 minutes starts', async () => {
  const s = hq(); endedInstall(s); s.land(1); s.ask(61);
  await s.tick(61);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60_000);

test('UNNAMED-ASK-KEEPS-THE-SPACING · unreadable last install retains immediate behavior', async () => {
  const s = hq(); endedInstall(s);
  appendFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), '{damaged\n');
  s.land(1); s.ask(9); await s.tick(9);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60_000);

test('UNNAMED-ASK-KEEPS-THE-SPACING · named security change asks immediately', async () => {
  const s = hq(); endedInstall(s); s.land(1, secret); s.ask(9, 'OP', { expected_sha: s.main() });
  await s.tick(9);
  expect(s.ledger.list({ status: 'open' })[0]?.answerCheck).toEqual({ kind: 'council-approval', option: 'a', files: [secret] });
  expect(s.calls).toEqual([]);
}, 60_000);

test('UNNAMED-ASK-KEEPS-THE-SPACING · hourly landing survives an expired ask', async () => {
  const s = hq(); endedInstall(s, 20); s.land(1); s.ask(1);
  await s.tick(61);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
  expect(s.why().at(-1)).toBe('hourly');
}, 60_000);

test('UNNAMED-ASK-KEEPS-THE-SPACING · high leverage retains its earlier clock', async () => {
  const s = hq(); endedInstall(s, 20);
  s.council({ claim: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] });
  s.land(21, 'src/loops/trigger-registry.ts'); s.ask(22, 'DIRECTOR');
  await s.tick(22); expect(s.calls).toEqual([]);
  const store = openMsgStore(defaultMsgStorePath(s.dir));
  try { expect(store.list('DIRECTOR').map(m => m.body).filter(body => body.includes('expected_sha'))).toHaveLength(1); }
  finally { store.close(); }
  await s.tick(30); expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60_000);

test('an ask one minute after an install starts the next one at once, also while the canary of the installed build runs', async () => {
  const s = hq();
  s.canary('fleet-canary-running');
  s.land(1);
  await s.tick(1);
  expect(s.calls).toEqual([]);
  s.ask(1);
  await s.tick(2);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60_000);

test('nobody but the named seats can ask, and an old or answered ask does not count', async () => {
  const s = hq();
  s.land(1, secret);
  s.ask(-1);                       // the installed build already answered this one
  s.ask(2, 'FLEET-LEAD');
  s.ask(2, 'OP', { hosts: 'spot-1' });
  await s.tick(3);
  expect(s.ledger.list({ status: 'open' })).toEqual([]);
  expect(s.calls).toEqual([]);
}, 60_000);

// ASK-NOT-ANSWERED-BY-TAB-UPDATE, 12-24 11:22: the tab update of the installed build started 18 seconds after an ask, and nobody answered the ask.
test.each([['update-all', 3, 1], ['rail', 3, 0], ['rail', 1, 1]] as const)('a %s row of the installed build at minute %p, the ask at 2: %p question', async (kind, minute, questions) => {
  const s = hq();
  s.land(1, secret);
  s.ask(2);
  mkdirSync(join(s.dir, 'stage-ledger'), { recursive: true });
  appendFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), JSON.stringify({ schema: 'stage-ledger/1', stage: 'rail', id: 'rail-after-ask-0', phase: 'request', at: at(minute).toISOString(),
    actor: 'OP', reason: 'wave', path: kind, subject: 'hq', meta: { kind, host: 'hq', door: 'test', target: s.info.commit } }) + '\n');
  await s.tick(4);
  expect(s.ledger.list({ status: 'open' }).length).toBe(questions);
}, 60_000);

test('an ask with a security file brings the question at once and installs nothing before the answer', async () => {
  const s = hq();
  s.land(1, secret);
  s.ask(2);
  await s.tick(2);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card?.title).toContain(s.main().slice(0, 12));
  expect(card?.answerCheck).toEqual({ kind: 'council-approval', option: 'a', files: [secret] }); // the answer is checked against what the rail counts
  expect(s.why().at(-1)).toStartWith('asked by OP (');
  expect(s.calls).toEqual([]);
  await s.tick(4);
  expect(s.calls).toEqual([]);
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'read ' + secret);
  await s.tick(5);
  await s.tick(6);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60_000);

test('an ask installs the newest GREEN commit, never a newer one that has not passed', async () => {
  const s = hq();
  s.land(1);
  const green = s.main();
  s.land(2);
  mainCheck(s.dir, 'red', s.main());
  writeFileSync(join(s.dir, 'land-rail/installable-main.json'), JSON.stringify({ head: green, at: at(1).toISOString(), since: {}, passed: [green] }));
  s.ask(3);
  await s.tick(3);
  expect(s.calls.map(c => c.sha)).toEqual([green]);
}, 60_000);

// RAIL-ASK-ONE-COMMIT, 12-24 01:18: the newest GREEN commit 6148631d4bb9 was broken, and nothing could ask for the GREEN commit before it.
/** Three landings after the installed build: the first and the last are GREEN, the middle one was never measured. */
function threeLanded(path?: string, remotes = 0) {
  const s = hq(remotes), shas: string[] = [];
  for (const m of [1, 2, 3]) { s.land(m, m === 1 ? path : undefined); shas.push(s.main()); }
  mainCheck(s.dir, 'green', shas[2]!);
  writeFileSync(join(s.dir, 'land-rail/installable-main.json'), JSON.stringify({ head: shas[2], at: at(3).toISOString(), since: {}, passed: [shas[0], shas[2]] }));
  return { s, shas };
}

test('RAIL-ASK-ONE-COMMIT · the named GREEN commit is installed, not a newer one, also with an older approval of the newer one', async () => {
  const { s, shas } = threeLanded();
  const pair = s.info.commit + '..' + shas[2];
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  writeFileSync(join(s.dir, 'loops/rail-on-landing.jsonl'), JSON.stringify({ at: at(3).toISOString(), pair, batch: pair, decision: 'auto' }) + '\n');
  s.ask(4, 'OP', { expected_sha: shas[0]! });
  await s.tick(4, { regular: true });   // the ask runs the rail at once, before anything decided it
  await s.tick(5);
  await s.tick(7);
  expect(s.calls.map(c => c.sha)).toEqual([shas[0]!]);
}, 60_000);

// NAMED-ASK-KEEPS-ITS-START, 12-29 20:32: the canary asked without a commit 35 s after the approval of a named one. The answer was not written for ten
// minutes, a line with the commit in both fields was seen by nobody, and the later ask then started a run that could only be refused.
test.each(['', 'and the seat asks again with the commit in both fields'])('NAMED-ASK-KEEPS-ITS-START · an ask without a commit after the answer holds the named install back for nothing %s', async again => {
  const s = hq(); endedInstall(s); s.land(1, secret); const named = s.main();
  s.ask(9, 'OP', { expected_sha: named }); await s.tick(9);
  const [card] = s.ledger.list({ status: 'open' });
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'read ' + secret);
  s.ask(10, 'OP', { why: 'canary not installed' });
  if (again) s.ask(10.2, 'OP', { expected_sha: named, urgent_sha: named });
  const before = s.fires().length;
  await s.tick(10.5, { regular: true }); // the rail looks before the answer is written
  for (const m of [11, 12, 13]) await s.tick(m, { phase: 'dev-normal' });
  expect(s.calls.map(c => c.sha)).toEqual([named]);
  expect(s.fires().slice(0, s.fires().length - before).map(f => f.status)).toEqual(['done']); // one run, and none that could only be refused
  expect(readFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), 'utf8')).not.toContain('canary not installed');
  s.land(14); for (const m of [15, 16]) await s.tick(m, { phase: 'dev-normal' });
  expect(s.calls).toHaveLength(1); // what landed later waits for the usual spacing
}, 60_000);

test('NAMED-ASK-KEEPS-ITS-START · a named ask that was refused holds back no ask without a commit', async () => {
  const s = hq(); endedInstall(s); s.land(1, secret);
  s.ask(20, 'OP', { expected_sha: s.main() }); await s.tick(20);
  s.ledger.decide(s.ledger.list({ status: 'open' })[0]!.id, 'b', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'no'); await s.tick(21);
  s.land(30); s.ask(61); await s.tick(61);
  const last = JSON.parse(readFileSync(receipts(s.dir), 'utf8').trim().split('\n').at(-1)!);
  expect(last.pair).toEndWith('..' + s.main()); // the question is about the newest commit, not the refused one
  expect(last.card).toBeTruthy();
}, 60_000);

/** Since #58133 an ask that names a commit starts no install by itself: the landing clock approves it and sends the request. Here the first
 *  try of that approved request fails on HQ and waits for the next one. */
const APPROVED = 'graph:rail-on-landing/GUARDIAN';
async function approvedAskWaits(s: ReturnType<typeof hq>, sha: string) {
  s.ask(4, 'OP', { expected_sha: sha });
  await s.tick(4, { hqFail: 'no answer' });
  const waiting = s.fires().filter(f => f.status === 'retry-wait').map(f => f.runId);
  expect(s.fires()).toHaveLength(1);
  expect(waiting).toHaveLength(1);
  expect(s.calls).toEqual([]);
  return waiting;
}
/** OP installs the same commit by hand while the approved request waits: a second trigger would only take the waiting one's place. */
async function handInstalls(s: ReturnType<typeof hq>, sha: string, { partial = false } = {}) {
  const hosts = [s.host, ...Array.from({ length: s.remotes }, (_, n) => s.host + '-' + (n + 1))];
  const world = resolveFacts({ policy: null, actors: hosts.map(name => ({ id: 'host:' + name, kind: 'host' as const, host: name,
    declaredState: 'on' as const, state: 'on' as const, reason: null,
    meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
  await railLedgerRun([], { stateRoot: s.dir, host: s.host, now: () => at(5), railAllowed: () => true, readWorldFacts: () => world, installedCommit: () => s.info.commit,
    installHost: async c => {
      if (partial && c.host === s.host + '-1') return { ok: false, installedSha: null, detail: 'offline', transportRc: 255 };
      s.calls.push({ sha: c.sha, actor: 'OP', why: 'by hand' });
      return { ok: true, installedSha: c.sha };
    }, env: { ELANOUS_ACTOR: 'OP', OPS_GRAPH: 'rail' }, out: () => {}, err: () => {} },
  { worldHosts: true, useDesired: true, expectedSha: sha, railDir: join(s.dir, 'seat/OP/rail') });
}

// INSTALLED-ASK-ENDS, 12-24 13:16: the ask of 12:59 failed first, waited, and installed the same build once more after the approved rail.
test('an ask whose commit was installed meanwhile ends without a second install; for a named server it still installs', async () => {
  const { s, shas } = threeLanded();
  await approvedAskWaits(s, shas[2]!);
  await handInstalls(s, shas[2]!);
  await s.tick(7);
  expect(s.calls.map(c => c.sha)).toEqual([shas[2]!]);
  await s.tick(20, { regular: true, rail: { installedCommit: () => shas[2]! } });  // the waiting ask tries again
  expect(s.fires().filter(f => f.status === 'retry-wait')).toEqual([]);
  expect(s.calls.map(c => c.sha)).toEqual([shas[2]!]);
  expect(readFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), 'utf8')).toContain(`up-to-date: no newer approved main than ${shas[2]}`);
  s.ask(22, 'OP', { expected_sha: shas[2]!, hosts: 'sim-' + process.pid });
  await s.tick(22, { regular: true, rail: { installedCommit: () => shas[2]! } });
  expect(readFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), 'utf8').match(/"namedHosts":true/gu)).toHaveLength(1);
  expect(s.calls.map(c => c.sha)).toEqual([shas[2]!, shas[2]!]);
}, 60_000);

// 12-26 10:07: an ask that failed first waited through a hold, although another run had installed its commit. It then ran before the newly approved build.
test.each([false, true])('a waiting request for the build that is installed gives way to the newly approved one; servers left behind: %p', async partial => {
  const { s, shas } = threeLanded(undefined, 4);
  const own = await approvedAskWaits(s, shas[2]!);
  await handInstalls(s, shas[2]!, { partial });
  const before = s.calls.length;
  s.info.commit = shas[2]!;
  s.land(8, secret);
  const newer = s.main();
  s.ask(9, 'DIRECTOR');
  await s.tick(9);
  expect(s.calls).toHaveLength(before);
  for (const m of [70, 71]) {   // an ask without a commit keeps the spacing after the last install
    await s.tick(m);
    for (const card of s.ledger.list({ status: 'open' })) s.ledger.decide(card.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'read ' + secret);
  }
  await s.tick(72);
  expect(s.fires().filter(f => own.includes(f.runId) && f.status === 'retry-wait')).toEqual([]);
  expect(s.calls.slice(before).map(c => c.sha)).toEqual(Array(5).fill(newer));
}, 60_000);

// INSTALLED-ASK-ENDS-WITHOUT-A-GONE-SPOT: a vanished spot should not restart the whole fleet.
test.each(['disposable', 'non-disposable', 'mixed'] as const)('a waiting ask after a %s host failure', async how => {
  const { s, shas } = threeLanded(undefined, 4);
  const ledger = join(s.dir, 'stage-ledger/rail.jsonl');
  const waiting = await approvedAskWaits(s, shas[2]!);
  await handInstalls(s, shas[2]!, { partial: true });
  const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const result = rows.filter(row => row.phase === 'result' && row.meta?.failedHosts?.length).at(-1);
  expect(result).toBeDefined();
  const gone = result.meta.failedHosts[0].host;
  if (how !== 'non-disposable') result.meta.isolatedHosts.find((host: { host: string }) => host.host === gone).disposable = true;
  if (how === 'mixed') result.meta.failedHosts.push({ host: 'persistent-server', detail: 'offline' });
  // A successful rail can still record the lost disposable host, as in the reported incident.
  result.outcome = 'done'; result.meta.rc = 0;
  writeFileSync(ledger, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const before = s.calls.length, desired = join(s.dir, 'seat/OP/rail/DESIRED.json');
  const desiredBefore = readFileSync(desired, 'utf8'), desiredStat = statSync(desired, { bigint: true });
  await s.tick(19.5, { regular: true, rail: { installedCommit: () => shas[2]! } });
  if (how === 'disposable') {
    expect(s.calls).toHaveLength(before);
    expect(readFileSync(desired, 'utf8')).toBe(desiredBefore);
    expect(statSync(desired, { bigint: true }).ctimeNs).toBe(desiredStat.ctimeNs);
    expect(readFileSync(ledger, 'utf8')).toContain(`left out disposable hosts: ${gone}`);
    expect(s.fires().filter(f => waiting.includes(f.runId) && f.status === 'retry-wait')).toEqual([]);
  } else {
    expect(s.calls.slice(before).map(c => c.actor)).toEqual(Array(5).fill(APPROVED));
  }
}, 60_000);

test.each([false, true])('two asks remember the left-out spot; caught up between asks: %s', async catchUp => {
  const { s, shas } = threeLanded(undefined, 4), sha = shas[2]!;
  const ledger = join(s.dir, 'stage-ledger/rail.jsonl');
  await approvedAskWaits(s, sha);
  await handInstalls(s, sha, { partial: true });
  const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const result = rows.filter(row => row.phase === 'result' && row.meta?.failedHosts?.length).at(-1);
  const gone = result.meta.failedHosts[0].host;
  result.meta.isolatedHosts.find((host: { host: string }) => host.host === gone).disposable = true;
  result.outcome = 'done'; result.meta.rc = 0;
  writeFileSync(ledger, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const host = 'sim-' + process.pid, installs: string[] = [];
  const world = resolveFacts({ policy: null, actors: [host, gone].map(name => ({ id: 'host:' + name, kind: 'host' as const, host: name,
    declaredState: 'on' as const, state: 'on' as const, reason: null,
    meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
  const run = (hosts?: string) => railLedgerRun([], { stateRoot: s.dir, host, now: () => at(6), railAllowed: () => true, readWorldFacts: () => world,
    installedCommit: () => sha, installHost: async c => { installs.push(c.host); return { ok: true, installedSha: c.sha }; },
    env: { ELANOUS_ACTOR: 'OP', OPS_GRAPH: 'rail' }, out: () => {}, err: () => {} },
  { worldHosts: true, useDesired: true, expectedSha: sha, hosts, railDir: join(s.dir, 'seat/OP/rail') });
  const last = () => projectRail(readRailRows(s.dir)).lastByKind.rail!;
  expect(await run()).toBe(4);
  expect(last().detail).toContain(`left out disposable hosts: ${gone}`);
  expect(installs).toEqual([]);
  if (catchUp) {
    expect(await run(gone)).toBe(0);
    expect(installs).toEqual([gone]);
    installs.length = 0;
  }
  expect(await run()).toBe(4);
  if (catchUp) expect(last().detail).not.toContain(gone);
  else expect(last().detail).toContain(`left out disposable hosts: ${gone}`);
  expect(installs).toEqual([]);
}, 60_000);

test.each(['a server was left behind', 'only named servers got it'])('a waiting ask still installs when %s', async how => {
  const { s, shas } = threeLanded(undefined, 4);
  const ledger = join(s.dir, 'stage-ledger/rail.jsonl');
  await approvedAskWaits(s, shas[2]!);
  await handInstalls(s, shas[2]!, { partial: how.includes('left behind') });
  if (how.includes('named')) writeFileSync(ledger, readFileSync(ledger, 'utf8').replaceAll('"installedHosts":', '"namedHosts":true,"installedHosts":'));
  const before = s.calls.length;
  expect(before).toBeGreaterThan(0);
  await s.tick(19.5, { regular: true, rail: { installedCommit: () => shas[2]! } });
  expect(s.calls.slice(before).map(c => c.actor)).toEqual(Array(5).fill(APPROVED)); // the approved request itself, on HQ and on every other server
}, 60_000);

test('a waiting request starts nothing while the installed build is unknown, and is tried again', async () => {
  const { s, shas } = threeLanded(undefined, 4);
  await approvedAskWaits(s, shas[2]!);
  await s.tick(19.5, { regular: true, unknown: true });
  expect(s.calls).toEqual([]);
  expect(s.results.at(-1)).toBe(2);
  await s.tick(20, { regular: true });
  expect(s.fires().map(f => f.status)).toEqual(['retry-wait']);
}, 60_000);

test('RAIL-ASK-ONE-COMMIT · a named commit that was not measured brings nothing, and no other commit instead', async () => {
  const { s, shas } = threeLanded();
  s.ask(4, 'OP', { expected_sha: shas[1]! });
  await s.tick(4);
  await s.tick(6);
  expect(s.calls).toEqual([]);
  expect(() => decidedMain(s.dir, join(s.dir, 'repo.git'), s.info.commit, shas[2]!, undefined, true, +at(6))).toThrow(`the asked commit ${shas[1]} is not measured GREEN`);
  s.ask(7);                        // a later ask without a commit takes the newest GREEN one again
  await s.tick(7);
  await s.tick(9);
  expect(s.calls.map(c => c.sha)).toEqual([shas[2]!]);
}, 60_000);

test('RAIL-ASK-ONE-COMMIT · with a security file the question ends at the named commit and its answer installs that one', async () => {
  const { s, shas } = threeLanded(secret);
  s.ask(4);
  await s.tick(4);
  const [wide] = s.ledger.list({ status: 'open' });
  expect(wide?.title).toContain(shas[2]!.slice(0, 12));
  s.ledger.decide(wide!.id, 'b', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'the newest GREEN commit is broken');
  await s.tick(5);
  s.ask(6, 'OP', { expected_sha: shas[0]! });
  await s.tick(6);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card?.title).toContain(shas[0]!.slice(0, 12));
  expect(s.calls).toEqual([]);
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'read ' + secret);
  await s.tick(8);
  await s.tick(10);
  expect(s.calls.map(c => c.sha)).toEqual([shas[0]!]);
}, 60_000);

// OLDER-ASK-DOES-NOT-REPLACE, 12-24 12:02: another hand named an older commit while the card of the first ask was open.
test('an ask for an older commit does not take the place of an open ask that contains it; asked on purpose it does', async () => {
  const { s, shas } = threeLanded(secret);
  expect(s.host).toBe(`sim-${process.pid}`);
  s.ask(4, 'OP', { expected_sha: shas[2]! });
  await s.tick(4);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card?.title).toContain(shas[2]!.slice(0, 12));
  s.ask(5, 'OP', { expected_sha: shas[0]! });
  await s.tick(5, { regular: true });
  expect(s.fires().filter(f => f.cause === 'predicate')).toEqual([]); // since #58133 it starts nothing by itself, so nothing waits for a retry either
  await s.tick(5.5);
  expect(s.ledger.list({ status: 'open' }).map(c => c.id)).toEqual([card!.id]);
  expect(askedNow(s.dir, s.info.commit, +at(5))?.sha).toBe(shas[2]!);
  s.ask(6, 'OP', { expected_sha: shas[0]!, hosts: 'sim-' + process.pid + '-1' });   // one server is to be caught up to that commit
  await s.tick(6, { regular: true });
  await s.tick(6.5);
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'read ' + secret);
  await s.tick(7);
  await s.tick(9);
  expect(s.calls.map(c => c.sha)).toEqual([shas[2]!]);
  expect(s.fires().filter(f => String(f.error).startsWith('an open ask for the newer commit'))).toEqual([]); // the one for the named server is not closed
  s.ask(10, 'OP', { expected_sha: shas[0]!, replace: 'yes' });
  expect(askedNow(s.dir, s.info.commit, +at(10))?.sha).toBe(shas[0]!);
  s.ask(11, 'OP', { expected_sha: shas[0]! });                       // asked again: what was replaced does not come back
  expect(askedNow(s.dir, s.info.commit, +at(11))?.sha).toBe(shas[0]!);
}, 60_000);

test('two asks while an install runs: one install at a time, then at most one more', async () => {
  const s = hq();
  s.land(1);
  const first = s.main();
  s.ask(2);
  let inside = 0;
  await s.tick(2, { onInstall: async () => {
    inside++;
    s.land(3); s.ask(3); s.ask(3, 'DIRECTOR');
    await s.tick(3);                // the clock of another process, while this install runs
    expect(s.calls).toEqual([]);
  } });
  expect(inside).toBe(1);
  expect(s.calls.map(c => c.sha)).toEqual([first]);
  Object.assign(s.info, { commit: first, installedAt: at(4).toISOString() });
  for (const m of [5, 6, 7, 8]) await s.tick(m);
  expect(s.calls.map(c => c.sha)).toEqual([first]); // the two asks keep the spacing after the last install
  for (const m of [62, 63, 64, 65]) {
    await s.tick(m);
    if (s.calls.length > 1) Object.assign(s.info, { commit: s.calls.at(-1)!.sha, installedAt: at(m).toISOString() });
  }
  expect(s.calls.map(c => c.sha)).toEqual([first, s.main()]);
}, 60_000);

test('an ask steps aside only while the cut or the publish step runs', async () => {
  const s = hq();
  s.land(1);
  s.ask(2);
  let step: string | null = '0.4.25 publish', waited = 0;
  await s.tick(2, { phase: 'publish', releaseStep: async () => step, sleep: async (ms: number) => { waited += ms; expect(s.calls).toEqual([]); if (waited >= 120_000) step = null; } });
  expect(waited).toBe(120_000);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
  const dir = join(s.dir, 'release-graph');
  const run = (v: string, id: string, status: string) => { mkdirSync(join(dir, v), { recursive: true }); writeFileSync(join(dir, v, 'state.json'), JSON.stringify({ version: v, steps: { [id]: { status } } })); };
  run('0.4.9', 'cut', 'running');   // an old run that died in its cut holds nothing
  run('0.4.25', 'verify', 'running');
  expect(releaseStepRunning(s.dir)).toBeNull();
  run('0.4.25', 'cut', 'running');
  expect(releaseStepRunning(s.dir)).toBe('0.4.25 cut');
}, 60_000);

test('without an ask: an hour for a usual landing, half an hour for one that frees a stage that is stuck', async () => {
  const usual = hq();
  usual.council({ claim: ['stuck_hands_open'] });
  usual.land(1, 'src/loops/trigger-registry.ts');
  await usual.tick(59);
  expect(usual.calls).toEqual([]);
  await usual.tick(60);
  expect(usual.calls).toHaveLength(1);
  expect(usual.why().at(-1)).toBe('hourly');

  const high = hq();
  high.council({ claim: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] });
  high.land(1, 'src/loops/trigger-registry.ts');
  await high.tick(29);
  expect(high.calls).toEqual([]);
  await high.tick(30);
  expect(high.calls.map(c => c.sha)).toEqual([high.main()]);
  expect(high.why().at(-1)).toContain('3 points: claim.stuck_hands_open, claim.idle_with_work, claim.assign_starvation');

  // The half hour has passed already: a repair that lands 40 minutes after the last install does not wait another one.
  const late = hq();
  late.council({ claim: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] });
  late.land(40, 'src/loops/trigger-registry.ts');
  await late.tick(40);
  expect(late.calls.map(c => c.sha)).toEqual([late.main()]);
}, 60_000);
