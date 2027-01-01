// RAIL-PLACE-ON-LAST-GOOD-VERSION — the real placement and harvest nodes over a real canary ledger and real install directories.
// Only the host's answer is faked. Replays 12-22: 21 canary rows, none passed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, nodePlace, readLedger, reviveCardedGoal, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetBatchCommand } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import { canaryPolicy } from '../../../kit/pr-steward/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { buildForFix } from '../../../cli/pr-land-conductor-map.js';
import { TEXT_REFUSED } from '../../../worker/launch-door.js';
import { installedVersions, versionState, type PlacementVersion } from '../../../worker/fleet-placement-version.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const [A, B, C] = ['a', 'b', 'c'].map(c => c.repeat(40)) as [string, string, string];
type Edge = 'proof' | 'nothing-proven' | 'broken-version' | 'gateway' | 'no-small-goal' | 'not-its-fault' | 'one-slow-brain' | 'graph-goal' | 'graph-goal-floor' | 'revived-goal';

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
  const place = (...goals: { small?: boolean; id?: string; row?: GoalRow }[]) => {
    const d = r.d(at(++tick)), l = readLedger(d), before = sent.length;
    for (const g of Object.keys(l.goals)) if (l.goals[g]!.status === 'verified') delete l.goals[g];
    goals.forEach((g, i) => { const id = g.id ?? `SIM-${tick}-${i}`; l.goals[id] = { ...original, ...g.row, id, files: [g.small ? `src/ux-sim/${id}.ts` : `src/kit/${id}.ts`] }; });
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
    assert.deepEqual(state(), { good: [], blocked: [], why: {}, newest: A, installs: [A] });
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
    if (edge === 'graph-goal') {
      for (const [key, value] of [['live', '1'], ['only_goal', 'WALKS-THE-GRAPH']] as const) assert.equal((await setOpsValue({ key: `body-wrap.yaml#${key}`, value, by: 'DIRECTOR', why: 'scene' }, { stateRoot: root })).ok, true);
      const b = join(prefix, 'versions', B), point = (sha: string) => { rmSync(join(prefix, 'current'), { force: true }); symlinkSync(join(prefix, 'versions', sha), join(prefix, 'current')); };
      point(A); renameSync(b, b + '.gone');             // this host missed the last rail
      const behind = place({ id: 'WALKS-THE-GRAPH' }, {});
      assert.deepEqual([behind.sent, behind.batch.goals.includes('WALKS-THE-GRAPH')], [['a1'], false]);   // the goal behind it is placed, it waits
      await finish(true);
      renameSync(b + '.gone', b); point(B);
      const p = place({ id: 'WALKS-THE-GRAPH' }, {});
      assert.deepEqual([p.sent, p.batch.goals, p.batch.versionTrial], [['b1'], ['WALKS-THE-GRAPH'], true]);   // it is the first work of the new version
      return { sent: sent.map(s => s.version!.sha[0]) };
    }
    if (edge === 'graph-goal-floor') {
      const name = async (value: string) => assert.equal((await setOpsValue({ key: 'body-wrap.yaml#only_goal', value, by: 'DIRECTOR', why: 'scene' }, { stateRoot: root })).ok, true);
      assert.equal((await setOpsValue({ key: 'body-wrap.yaml#live', value: '1', by: 'DIRECTOR', why: 'scene' }, { stateRoot: root })).ok, true);
      const point = (sha: string) => { rmSync(join(prefix, 'current'), { force: true }); symlinkSync(join(prefix, 'versions', sha), join(prefix, 'current')); };
      // Another goal each round: one that started three times in a day waits for its cause.
      let id = ''; const walk = async () => { const p = place({ id }, {}); const on = p.batch.goals.includes(id) ? p.sent[0]![0] : 'waits'; if (p.sent.length) await finish(true); return on; };
      // HQ installed A, then B, then C; the hosts still differ. The fix the goal needs came with B.
      install(C); const c = join(prefix, 'versions', C), away = c + '.gone', seen: string[] = [];
      for (const floor of [`@${B.slice(0, 12)}`, '', `@${'d'.repeat(12)}`]) {
        id = `WALKS-THE-GRAPH-${seen.length}`; await name(id + floor); renameSync(c, away);
        point(A); seen.push(await walk()); point(B); seen.push(await walk());
        renameSync(away, c); point(C); seen.push(await walk());
      }
      // With the floor B takes it while C is on its way. Without one, or with one HQ never installed, only C does.
      assert.deepEqual(seen, ['waits', 'b', 'c', 'waits', 'waits', 'c', 'waits', 'waits', 'c']);
      await name(`WALKS-THE-GRAPH@${A.slice(0, 12)}`);
      rmSync(prefix, { recursive: true });
      const p = place({ id: 'WALKS-THE-GRAPH' }, {});
      assert.deepEqual([p.sent, p.batch.goals.includes('WALKS-THE-GRAPH')], [['-1'], false]);   // unreadable: the goal behind it is placed, it waits
      return { seen };
    }
    if (edge === 'revived-goal') {
      const seen: string[] = [], outs: unknown[] = [];
      const point = (sha: string) => { rmSync(join(prefix, 'current'), { force: true }); symlinkSync(join(prefix, 'versions', sha), join(prefix, 'current')); };
      const revive = (needs?: string): GoalRow => {
        const d = r.d(at(++tick)), l = readLedger(d);
        l.goals['FAILED-ON-A'] = { ...original, id: 'FAILED-ON-A', status: 'carded', goal: 'Task: finish the part', summary: `${TEXT_REFUSED} (recursive rm): > it tried` } as GoalRow;
        writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(l));
        reviveCardedGoal(d, 'FAILED-ON-A', 'OP', () => { throw new Error('GitHub was asked'); }, needs);
        return readLedger(d).goals['FAILED-ON-A']!;
      };
      const walk = async (row: GoalRow) => { const id = `FAILED-ON-A-${seen.length}`; const p = place({ id, row }, {}); outs.push(p.out); const on = p.batch.goals.includes(id) ? p.sent.find(x => x)![0] : 'waits'; if (p.sent.length) await finish(true); return on; };
      const prove = async () => { place({ small: true }); await finish(true); };
      // HQ installed A, B, C. The goal failed on A; the fix came with B. This server is behind, then catches up.
      const c = join(prefix, 'versions', C), b = join(prefix, 'versions', B), gone = (dir: string) => renameSync(dir, dir + '.gone'), back = (dir: string) => renameSync(dir + '.gone', dir);
      install(C);
      const inBuild = (fix: string) => (_: string, build: string) => fix === 'b' ? build !== A : false;
      const named = revive(buildForFix('f'.repeat(40), root, inBuild('b'))), plain = revive();
      assert.deepEqual([named.needsBuild, plain.needsBuild, named.status], [B, C, 'verified']);   // the oldest build with the fix · without a name the last one
      assert.throws(() => buildForFix('f'.repeat(40), root, inBuild('none')), /no installed build holds ffffffffffff yet/u);
      assert.throws(() => buildForFix('b'.repeat(12), root, inBuild('b')), /full 40-character commit/u);
      for (const row of [named, plain]) {
        gone(c); gone(b); point(A); seen.push(await walk(row));
        // A build that is new there is proven by a small goal first; until then the other work runs on the build before it, and the goal waits.
        back(b); point(B); if (row === named) { seen.push(await walk(row)); await prove(); } seen.push(await walk(row));
        back(c); point(C); if (row === named) await prove(); seen.push(await walk(row));
      }
      assert.deepEqual(seen, ['waits', 'waits', 'b', 'c', 'waits', 'waits', 'c'], JSON.stringify(outs));   // the goal behind it is placed every time
      return { seen };
    }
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
  ['graph-goal', 'A goal named for the graph waits for the version HQ installed last, and is its first work'],
  ['graph-goal-floor', 'A named goal runs on any version from the one it needs, while hosts are on different versions'],
  ['revived-goal', 'A revived goal goes only to a server whose build holds the fix it was revived for'],
  ['gateway', 'A gateway host is placed without a version choice']] as [Edge, string][]).map(([edge, title]) => ({
  id: `${ID}-${edge.toUpperCase()}`, title,
  async run(ctx) { ctx.recorder.event('placement-version', await lastGoodScene(ctx.universeRoot, edge)); return { ok: true }; },
}));
