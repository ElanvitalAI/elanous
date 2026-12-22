// RAIL-PLACE-ON-LAST-GOOD-VERSION — the real placement and harvest nodes over a real canary ledger and real install directories.
// Only the host's answer is faked. Replays 12-22: 21 canary rows, none passed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetBatchCommand } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import { canaryPolicy } from '../../../kit/pr-steward/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { installedVersions, versionState, type PlacementVersion } from '../../../worker/fleet-placement-version.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const [A, B, C] = ['a', 'b', 'c'].map(c => c.repeat(40)) as [string, string, string];
type Edge = 'proof' | 'nothing-proven' | 'broken-version' | 'gateway' | 'no-small-goal' | 'not-its-fault' | 'one-slow-brain';

export async function lastGoodScene(root: string, edge: Edge) {
  mkdirSync(root, { recursive: true });
  const prefix = join(root, 'install'), db = canaryLedger(root), T0 = Date.now();
  const sent: { version?: PlacementVersion; goals: string[] }[] = [];
  const mails: string[] = [];
  let tick = 0, asked = 0, refuse = false, result: string | null = null;
  const r = rig(join(root, 'loops', 'fleet'), 'SIM-GOAL', () => false, {
    installedVersions: (_, good, blocked, since) => { asked++; return installedVersions(prefix, good, blocked, since); },
    ...(edge === 'gateway' ? { gateway: () => true } : {}),
    launch: (_, __, goals, ___, ____, version) => { sent.push({ version, goals: goals.map(g => g.id) }); return refuse ? { ok: false, detail: 'ssh: connect to host sim port 22: Operation timed out' } : { ok: true, detail: 'sent' }; },
    mail: (key, _, to, body) => { if (key.startsWith('fleet-version-')) mails.push(`${to}: ${body}`); return true; },
    readBatch: () => result,
  });
  const original = readLedger(r.d(new Date())).goals['SIM-GOAL']!;
  const at = (n: number) => new Date(T0 + n * 60_000);
  const install = (sha: string, days = 0) => {
    db.query("INSERT INTO installs VALUES (?,?,'fleet-canary-open',?,1)").run(sha, at(++tick).toISOString(), 'rail-' + sha[0]);
    db.query('INSERT INTO results VALUES (?,?,?)').run(sha, 'canary-short', JSON.stringify({ installSha: sha, goal: 'canary-short', stage: 'S1', reason: 'place/not-eligible' }));
    const dir = join(prefix, 'versions', sha), bin = join(dir, 'node_modules', 'elanous', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, 'install.json'), JSON.stringify({ commit: sha, installedAt: at(tick - days * 1440).toISOString() }));
    writeFileSync(join(bin, 'elanous.mjs'), '');
    rmSync(join(prefix, 'current'), { force: true });
    symlinkSync(dir, join(prefix, 'current'));
  };
  /** Queue goals (small = touches only simulation files), place once, and name what each batch ran on. */
  const place = (...goals: { small?: boolean }[]) => {
    const d = r.d(at(++tick)), l = readLedger(d), before = sent.length;
    for (const g of Object.keys(l.goals)) if (l.goals[g]!.status === 'verified') delete l.goals[g];
    goals.forEach((g, i) => { const id = `SIM-${tick}-${i}`; l.goals[id] = { ...original, id, files: [g.small ? `src/ux-sim/${id}.ts` : `src/kit/${id}.ts`] }; });
    writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(l));
    r.hosts = ['sim-worker-' + tick];   // every host has the same installations
    const out = nodePlace(d);
    return { out, sent: sent.slice(before).map(s => `${s.version?.sha[0] ?? '-'}${s.goals.length}`), batch: Object.values(readLedger(d).batches).at(-1)! };
  };
  const finish = async (done: boolean, why = 'the build does not start') => {
    const d = r.d(at(++tick)), ids = Object.values(readLedger(d).batches).filter(b => b.state === 'placed').flatMap(b => b.goals);
    result = JSON.stringify({ envelopes: ids.map(id => ({ id, state: done ? 'done' : 'failed', summary: done ? 'finished' : why })) });
    await nodeHarvest(d); result = null;
  };
  const state = () => versionState(root, Object.values(readLedger(r.d(at(tick))).batches));
  try {
    install(A);
    if (edge === 'gateway') {
      const p = place({});
      assert.deepEqual([p.sent, asked], [['-1'], 0]);   // its image carries the version: placed, never refused
      return { sent: p.sent };
    }
    assert.deepEqual(state(), { good: [], blocked: [], why: {} });
    const first = place({});
    assert.deepEqual(first.sent, ['a1']);               // nothing is proven anywhere, and the work still goes
    if (edge === 'nothing-proven') {
      const regressed = (sha: string) => db.query('INSERT INTO results VALUES (?,?,?)').run(sha, 'implement', JSON.stringify({ installSha: sha, stage: 'S9', reason: [...canaryPolicy().regressions][0] }));
      install(C, 21); install(B); regressed(B);
      assert.deepEqual(place({}).sent, ['a1']);         // the new version failed and none is proven: the recent one before it
      regressed(A);
      assert.deepEqual(place({}).sent, []);             // only the version of a weeks-old image is left: this host takes nothing
      rmSync(prefix, { recursive: true });
      assert.deepEqual(place({}).sent, ['-1']);         // the host's answer is unreadable: as before this change
      return { sent: sent.map(s => s.version?.sha[0] ?? null) };
    }
    await finish(true);
    assert.deepEqual(state().good, [A]);
    const note = db.query('SELECT by, reason FROM decisions WHERE installSha=?').get(A) as { by: string; reason: string };
    assert(note.by === 'fleet-trial' && note.reason.startsWith('Canary not measured (place/not-eligible); real work stood in'));
    install(B);
    assert.deepEqual(place({}).sent, ['a1']);           // no small goal: the new version waits, the work does not
    await finish(true);
    const { goalsMax, failMax, waitMin, tell } = canaryPolicy().trial;
    if (edge === 'no-small-goal') {
      tick += waitMin / 2; install(C);                  // another rail in between does not restart the clock
      assert.deepEqual(place({}).sent, ['a1']); await finish(true);
      tick += waitMin / 2;
      const p = place({}, {});
      assert.deepEqual([p.sent.includes('c1'), p.sent.length, mails], [true, 1, []]);   // one ordinary goal, not the queue
      assert.deepEqual(place({}).sent, ['a1']);
      await finish(true);
      assert.deepEqual([state().good[0], place({}).sent], [C, ['c1']]);
      return { sent: sent.map(s => s.version!.sha[0]) };
    }
    if (edge === 'one-slow-brain') {
      const thought = (payer: string) => { const d = r.d(at(tick)), l = readLedger(d); Object.values(l.batches).find(b => b.state === 'placed' && b.versionTrial)!.brain = { route: payer, payer }; writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(l)); };
      const tryOn = async (payer: string, done = false) => { const p = place({ small: true }); assert.equal(p.batch.versionTrial, true); thought(payer); await finish(done, 'agy acp timeout: ACP hand turn timeout'); };
      for (let i = 0; i < failMax; i++) await tryOn('agy');
      assert.deepEqual([state().blocked, mails], [[], []]);   // one slow brain is not yet the version's failure
      await tryOn('codex', true);
      assert.deepEqual(state().good[0], B);                    // the other brain finished: the version is fine
      install(C);
      for (let i = 0; i < failMax; i++) await tryOn('agy');
      await tryOn('codex');
      assert.deepEqual(state().blocked, [C]);                  // two brains, the same result
      return { sent: sent.map(s => s.version!.sha[0]) };
    }
    if (edge === 'not-its-fault') {
      for (const why of ['You have hit your usage limit', 'agy: RESOURCE_EXHAUSTED', 'HTTP 429', 'fatal: no space left on device', 'brain relay saturated']) {
        assert.deepEqual(place({ small: true }).sent, ['b1'], why);
        await finish(false, why);
      }
      assert.deepEqual(state().blocked, []);            // three failures, none of them the version's
      refuse = true;
      place({ small: true }); refuse = false; await finish(false);
      assert.deepEqual([state().blocked, mails], [[], []]);
      tick += waitMin; place();                         // still nothing could be tried on it: say so once
      place();
      assert.deepEqual(mails.map(m => m.split(':')[0]), tell);
      assert(mails.every(m => m.includes(B.slice(0, 12)) && m.includes('has not been tried')));
      return { mails };
    }
    if (edge === 'broken-version') {
      for (let i = 0; i < failMax; i++) {
        const p = place({ small: true });
        assert.deepEqual([p.sent, p.batch.versionTrial], [['b1'], true]);
        assert.deepEqual(place({}).sent, ['a1']);       // while the new version is being tried, the rest runs on the old one
        await finish(false);
      }
      assert.deepEqual(state().blocked, [B]);
      assert.deepEqual(place({ small: true }).sent, ['a1']);
      assert.deepEqual(mails.map(m => m.split(':')[0]), tell);   // told once, with the version and the reason
      assert(mails.every(m => m.includes(B.slice(0, 12)) && m.includes('the build does not start')));
      install(C);
      db.query('INSERT INTO results VALUES (?,?,?)').run(C, 'implement', JSON.stringify({ installSha: C, stage: 'S9', reason: [...canaryPolicy().regressions][0] }));
      assert.deepEqual(place({ small: true }).sent, ['a1']);   // a canary regression blocks at once, without a trial
      assert.equal(mails.length, 2 * tell.length);
      return { mails, sent: sent.map(s => s.version!.sha[0]), blocked: state().blocked.map(s => s[0]) };
    }
    const trial = place({ small: true }, { small: true }, { small: true });
    assert(trial.batch.goals.length <= goalsMax && trial.sent[0]!.startsWith('b'));
    const running = sent.at(-1)!.version!;
    await finish(true);
    assert.deepEqual([state().good, place({}).sent], [[B, A], ['b1']]);   // it finished work: now it is the default
    const command = fleetBatchCommand({ version: running, universe: { stamp: { kind: 'prod' } as never, patch: null }, workDir: root, runId: 'sim' });
    writeFileSync(join(running.root, 'bin', 'elanous.mjs'), 'console.log(process.env.ELANOUS_HOME, process.argv.slice(2).join(" "))');
    install(C);   // the pointer moves on, the pinned command does not
    assert.equal(execFileSync(command[0]!, command.slice(1), { encoding: 'utf8', env: { ...process.env, ELANOUS_HOME: '' } }).trim(), `${prefix} fleet batch`);
    return { sent: sent.map(s => s.version!.sha[0]), events: readFileSync(join(r.d(at(tick)).dir, 'events.jsonl'), 'utf8').split('\n').length };
  } finally { db.close(); }
}

const ID = 'GOAL-RAIL-PLACE-ON-LAST-GOOD-VERSION';
export const simWorldScenarios: readonly SimWorldScenario[] = ([['proof', 'A new version takes one small batch, then becomes the default'],
  ['nothing-proven', 'No version is proven anywhere: placement goes on'], ['broken-version', 'A broken new version is blocked and work goes on with the old one'],
  ['no-small-goal', 'No goal that is easy to undo is queued: one ordinary goal tries the new version'], ['not-its-fault', 'Failures of the host or the brain do not block the new version'],
  ['one-slow-brain', 'One brain failing twice does not block the new version, a second brain failing too does'],
  ['gateway', 'A gateway host is placed without a version choice']] as [Edge, string][]).map(([edge, title]) => ({
  id: `${ID}-${edge.toUpperCase()}`, title,
  async run(ctx) { ctx.recorder.event('placement-version', await lastGoodScene(ctx.universeRoot, edge)); return { ok: true }; },
}));
