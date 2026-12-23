// INSTALL-ANY-TIME (CEO 12-23 22:42): the regular install is hourly, a high-leverage repair comes after 30 minutes, an ask or an urgent patch any
// time. The real triggers, the real rail graph and the real `rail run`; git and the ledgers are real files, the servers are played.
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { decidedMain, receipts } from '../../../loops/rail-landing.js';
import { releaseStepRunning } from '../../../release-loop/release-graph-exec.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { mainCheck, scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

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
  return { ...s, land: (m: number, path?: string) => s.land(T + m, path), tick: (m: number, o = {}) => s.tick(T + m, o), ask, why, canary, council };
}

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

test('an ask with a security file brings the question at once and installs nothing before the answer', async () => {
  const s = hq();
  s.land(1, secret);
  s.ask(2);
  await s.tick(2);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card?.title).toContain(s.main().slice(0, 12));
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
function threeLanded(path?: string) {
  const s = hq(), shas: string[] = [];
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
  await s.tick(4);
  await s.tick(6);
  expect(s.calls.map(c => c.sha)).toEqual([shas[0]!]);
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
