// SYSTEM-FIRST-HAND-ONLY-AFTER-A-SET-TIME. A pull-request number says nothing about the pull request.
// With system landing on, the system takes every pull request it is otherwise allowed to land, whether the number ends in 99 or 01.
// 0 still turns system landing off. The hand line is told it may land one only when the system may not, or had the head for the set
// time and did nothing with it (no check asked or running, no place in a train, no merge under way). The time starts when the head
// first becomes ready, survives a restart of the question, and a new head starts again. An answer that cannot be read never means land.
// Real: systemTakes, the share command, the hand-back book, the queue file, the desk store, the train ledger, the merge step.
// Given: GitHub's answer, the check program, the land command (canary world).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { headReadyAt } from '../../../land-graph/train/hand-back.js';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { systemTakes } from '../../../land-graph/train/live.js';
import { SHARE_KEY, systemOwns } from '../../../land-graph/train/system-share.js';
import { readShareAndPool, SHARE_OPS_KEY } from '../../../kit/resource-facts/check-pool.js';
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const ENDS_01 = 51001, ENDS_99 = 51099, PROTECTED = 51050, MIN = 60_000;
const FILES = { [ENDS_01]: 'docs/notes/one.md', [ENDS_99]: 'docs/notes/ninety-nine.md', [PROTECTED]: 'src/vault/open.ts' };

function line(words: string): string {
  return words.split(' ')[1] ?? words;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SYSTEM-FIRST-HAND-ONLY-AFTER-A-SET-TIME',
  title: 'The system takes every pull request it may land; the hand line takes one only after a set time',
  async run(ctx) {
    const w = await world(ctx.universeRoot, '100', FILES);
    await w.set('system_share_pct', '60');
    await w.set('system_lands.named', 'docs,tests');
    await w.set('system_lands.hand_back_min', '20');
    const head = (pr: number) => w.heads.get(pr)!;
    const short = (pr: number) => head(pr).slice(0, 12);
    const t0 = 1_700_000_000_000;
    const ask = (pr: number, at: number) => systemTakes(w.paths, pr, short(pr), { ledgerFile: w.paths.ledgerFile, now: at });
    const said: string[] = [];
    let clock = t0;
    const cli = new Command();
    registerLandTrainCommand(cli, { paths: () => w.paths, print: x => { said.push(x); }, now: () => clock });
    const share = async (pr: number, at = t0) => {
      said.length = 0; clock = at;
      await cli.parseAsync(['train', 'share', `${pr}@${short(pr)}`], { from: 'user' });
      return said.join('\n');
    };
    const door = (pr: number, at: number) => {
      const why = ask(pr, at);
      return why.startsWith('proof only:') ? 'hold' : /cannot be read|unreadable/i.test(why) ? 'unread' : why ? 'hand' : 'system';
    };

    const checks: Record<string, boolean> = {};
    // C1: share above 0 takes a number ending in 99 exactly as one ending in 01.
    const own99 = systemOwns(ENDS_99, 60), own01 = systemOwns(ENDS_01, 60), ownOff = systemOwns(ENDS_99, 0);
    const first99 = door(ENDS_99, t0), first01 = door(ENDS_01, t0);
    checks.bothNumbersAreTheSystems = own99 && own01 && !ownOff && first99 === 'system' && first01 === 'system';
    const printed = await share(ENDS_99, t0);
    const printedEarly = await share(ENDS_99, t0 + 19 * MIN);
    checks.shareCommandAgrees = printed.startsWith(`${ENDS_99} system`) && printedEarly.startsWith(`${ENDS_99} system`);

    // The system may not land a protected path: the hand line is told at once, before the set time.
    const protectedNow = door(PROTECTED, t0);
    checks.protectedIsTheHandsAtOnce = protectedNow === 'hand';

    // Before the set time, and with nothing done, the system still keeps a head it may land.
    const early = door(ENDS_99, t0 + 19 * MIN);
    checks.earlyStaysTheSystems = early === 'system';

    // E1: a check asked for this head is still running when the set time is over: the system keeps it.
    // The question orders the check; the scene only marks that same row running, then done.
    const whileRunning = door(ENDS_99, t0 + 19 * MIN);
    const store = liveDeskStore(w.paths.stateRoot);
    const open = store.list('cheap-check-').filter(j => j.params.pr === String(ENDS_99) && (j.status === 'queued' || j.status === 'running'));
    checks.runningCheckKeepsIt = whileRunning === 'system' && open.length > 0;
    for (const job of open) store.write({ ...job, status: 'running', host: 'sim-host' });
    checks.stillRunningKeepsIt = door(ENDS_99, t0 + 19 * MIN) === 'system';
    for (const job of store.list('cheap-check-').filter(j => j.params.pr === String(ENDS_99) && j.status !== 'done')) {
      store.write({ ...job, status: 'done', endedAt: new Date(t0 + 39 * MIN).toISOString(), updatedAt: new Date(t0 + 39 * MIN).toISOString(), result: { rc: 0 } });
    }
    checks.checkEnded = store.list('cheap-check-').filter(j => j.params.pr === String(ENDS_99)).every(j => j.status === 'done');

    // This head was asked for and has ended, with no train activity: it goes to the hand line after the set time.
    const endedJobs = store.list('cheap-check-').filter(j => j.params.pr === String(ENDS_01));
    for (const job of endedJobs) store.write({ ...job, status: 'done', endedAt: new Date(t0 + 19 * MIN).toISOString(), updatedAt: new Date(t0 + 19 * MIN).toISOString(), result: { rc: 0 } });
    const asked01 = readFileSync(w.paths.ledgerFile, 'utf8').split('\n').some(line => line.includes('"event":"train.desk-asked"') && line.includes(`"pr":${ENDS_01}`));
    checks.endedCheckAloneGoesToHand = endedJobs.length > 0 && asked01 && door(ENDS_01, t0 + 20 * MIN) === 'hand';

    // A place in the train keeps it too.
    const queueFile = landTrainQueuePath(w.paths.stateRoot, {});
    mkdirSync(dirname(queueFile), { recursive: true });
    writeFileSync(queueFile, `${ENDS_99}|p1 head=${short(ENDS_99)} receipt=sim\n`);
    const whileQueued = door(ENDS_99, t0 + 19 * MIN);
    checks.placeInTrainKeepsIt = whileQueued === 'system';
    writeFileSync(queueFile, '');
    for (const job of liveDeskStore(w.paths.stateRoot).list('cheap-check-').filter(j => j.params.pr === String(ENDS_99) && j.status !== 'done')) {
      liveDeskStore(w.paths.stateRoot).write({ ...job, status: 'done', endedAt: new Date(t0 + 19 * MIN).toISOString(), updatedAt: new Date(t0 + 19 * MIN).toISOString(), result: { rc: 0 } });
    }

    // A merge under way keeps it.
    appendFileSync(w.paths.ledgerFile, JSON.stringify({ at: new Date(t0 + 18 * MIN).toISOString(), event: 'train.take', prs: [ENDS_99] }) + '\n');
    const whileMerging = door(ENDS_99, t0 + 19 * MIN);
    checks.mergeUnderwayKeepsIt = whileMerging === 'system';
    appendFileSync(w.paths.ledgerFile, JSON.stringify({ at: new Date(t0 + 19 * MIN).toISOString(), event: 'train.car-left', pr: ENDS_99, head: short(ENDS_99) }) + '\n');
    for (const job of liveDeskStore(w.paths.stateRoot).list('cheap-check-').filter(j => j.status !== 'done' && j.status !== 'failed' && j.status !== 'lost' && j.status !== 'cancelled')) {
      liveDeskStore(w.paths.stateRoot).write({ ...job, status: 'done', endedAt: new Date(t0 + 19 * MIN).toISOString(), updatedAt: new Date(t0 + 19 * MIN).toISOString(), result: { rc: 0 } });
    }

    // The same head with no check, no place and no merge, after the set time, goes to the hand line.
    const quiet = door(ENDS_99, t0 + 20 * MIN);
    const quietPrinted = await share(ENDS_99, t0 + 20 * MIN);
    checks.quietAfterTheSetTimeIsTheHands = quiet === 'hand' && quietPrinted.startsWith(`${ENDS_99} hand`);

    // The ready time was the first question, and a later question does not move it.
    const ready = headReadyAt(w.paths.stateRoot, ENDS_99, head(ENDS_99));
    checks.readyTimeIsTheFirstAndSurvives = ready === t0;
    const again = door(ENDS_99, t0 + 25 * MIN);
    checks.stillTheHands = again === 'hand' && headReadyAt(w.paths.stateRoot, ENDS_99, head(ENDS_99)) === t0;

    // A new head starts the time again.
    w.push(ENDS_99, 'a new head of the same pull request\n');
    const fresh = door(ENDS_99, t0 + 26 * MIN);
    const freshReady = headReadyAt(w.paths.stateRoot, ENDS_99, head(ENDS_99));
    checks.newHeadStartsAgain = fresh === 'system' && freshReady === t0 + 26 * MIN;

    // Share 0 still means the system lands nothing, including a number it would otherwise take.
    await w.set('system_share_pct', '0');
    const off99 = door(ENDS_99, t0 + 27 * MIN), off01 = door(ENDS_01, t0 + 27 * MIN);
    checks.shareZeroLandsNothing = off99 === 'hand' && off01 === 'hand' && !systemOwns(ENDS_01, 0);
    const landedOff = await serve(w, [ENDS_99, ENDS_01], { line: '-off' });
    checks.shareZeroMergesNothing = landedOff.merged === '';

    // The ledger key the check servers follow is unchanged.
    const pool = readShareAndPool(w.paths.stateRoot, t0 + 27 * MIN);
    checks.ledgerKeyUnchanged = SHARE_KEY === 'land-train.yaml#system_share_pct' && SHARE_OPS_KEY === SHARE_KEY && pool.sharePct === 0 && pool.hasLedgerShare;

    // U1: eight pull requests ending in 00..99 turn green while the train is busy with another car. All eight are the system's.
    await w.set('system_share_pct', '60');
    const eight = [51000, 51001, 51020, 51040, 51060, 51080, 51098, 51099];
    const more: Record<number, string> = {};
    for (const pr of eight) more[pr] = `docs/notes/n${pr}.md`;
    const eightRoot = join(ctx.universeRoot, 'eight'); mkdirSync(eightRoot, { recursive: true });
    const busy = await world(eightRoot, '100', { ...more, 51050: 'docs/notes/busy.md' });
    await busy.set('system_share_pct', '60');
    await busy.set('system_lands.named', 'docs,tests');
    const other = 51050;
    appendFileSync(busy.paths.ledgerFile, JSON.stringify({ at: new Date(t0).toISOString(), event: 'train.take', prs: [other] }) + '\n');
    const eightOwn = eight.map(pr => systemTakes(busy.paths, pr, busy.heads.get(pr)!.slice(0, 12), { ledgerFile: busy.paths.ledgerFile, now: t0 }) === '');
    const rode = await serve(busy, eight, { line: '-eight' });
    checks.eightWhileBusy = eightOwn.every(Boolean) && eight.every(pr => rode.merged.split(',').includes(String(pr)));

    // Each timing case has its own head and clock so a hand-back cannot affect another case.
    const timing = async (name: string) => {
      const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
      const v = await world(root, '100', { [ENDS_99]: 'docs/timing.md' }); // not-policy: synthetic scenario time or fixture value
      await v.set('system_share_pct', '60'); await v.set('system_lands.named', 'docs,tests'); // not-policy: synthetic scenario time or fixture value
      await v.set('system_lands.hand_back_min', '20'); // not-policy: synthetic scenario time or fixture value
      const h = v.heads.get(ENDS_99)!.slice(0, 12); // not-policy: synthetic scenario time or fixture value
      const askAt = (minute: number) => systemTakes(v.paths, ENDS_99, h, { ledgerFile: v.paths.ledgerFile, now: t0 + minute * MIN }); // not-policy: synthetic scenario time or fixture value
      const event = (minute: number, event: string, fields: Record<string, unknown> = {}) => appendFileSync(v.paths.ledgerFile, JSON.stringify({ at: new Date(t0 + minute * MIN).toISOString(), event, ...fields }) + '\n');
      return { v, h, askAt, event };
    };
    const queued = await timing('timing-queue'); queued.askAt(0); // not-policy: synthetic scenario time or fixture value
    const qfile = landTrainQueuePath(queued.v.paths.stateRoot, {}); mkdirSync(dirname(qfile), { recursive: true });
    writeFileSync(qfile, `${ENDS_99}|p1 head=${queued.h}\n`); // not-policy: synthetic scenario time or fixture value
    queued.event(38, 'train.take', { prs: [1] }); // not-policy: synthetic departure keeps the worker moving
    checks.queuedBound = queued.askAt(39) === '' && queued.askAt(40).includes('handed-back'); // not-policy: synthetic scenario time or fixture value
    const stopped = await timing('timing-stopped'); stopped.askAt(0); // not-policy: synthetic scenario time or fixture value
    const sq = landTrainQueuePath(stopped.v.paths.stateRoot, {}); mkdirSync(dirname(sq), { recursive: true }); writeFileSync(sq, `${ENDS_99}|p1 head=${stopped.h}\n`); // not-policy: synthetic scenario time or fixture value
    stopped.event(0, 'train.green-intake', { pr: ENDS_99, head: stopped.h }); // not-policy: synthetic scenario time or fixture value
    checks.stoppedGivesAtOnce = stopped.askAt(10).includes('handed-back'); // not-policy: synthetic scenario time or fixture value
    const running = await timing('timing-running'); running.askAt(0); // not-policy: synthetic scenario time or fixture value
    const desk = liveDeskStore(running.v.paths.stateRoot);
    for (const job of desk.list('cheap-check-').filter(j => j.params.pr === String(ENDS_99))) desk.write({ ...job, status: 'running', host: 'sim-host' }); // not-policy: synthetic scenario time or fixture value
    checks.runningBound = running.askAt(39) === '' && running.askAt(40).includes('handed-back'); // not-policy: synthetic scenario time or fixture value
    const silent = await timing('timing-silent'); silent.askAt(0); // not-policy: synthetic scenario time or fixture value
    silent.event(35, 'train.take', { prs: [ENDS_99] }); // not-policy: synthetic scenario time or fixture value
    checks.silentTrainGives = silent.askAt(54) === '' && silent.askAt(55).includes('handed-back'); // not-policy: synthetic scenario time or fixture value
    const merging = await timing('timing-merge'); merging.askAt(0); // not-policy: synthetic scenario time or fixture value
    merging.event(1, 'train.take', { prs: [ENDS_99] }); merging.event(2, 'train.merge-start', { pr: ENDS_99, head: merging.h }); // not-policy: synthetic scenario time or fixture value
    checks.mergeNeverGiven = merging.askAt(60) === ''; // not-policy: synthetic scenario time or fixture value

    // An unreadable book never authorizes a landing.
    await w.set('system_share_pct', '60');
    writeFileSync(join(w.paths.stateRoot, 'land-graph', 'hand-back.json'), '{');
    let unread = '';
    try { unread = ask(ENDS_01, t0 + 30 * MIN); } catch (e) { unread = `cannot be read: ${String(e).slice(0, 80)}`; }
    checks.unreadableNeverAuthorizes = /cannot be read|unreadable/i.test(unread) && !unread.startsWith('system') && line(`x ${unread}`) !== 'system';
    const unreadRows = () => readFileSync(w.paths.ledgerFile, 'utf8').split('\n').filter(row => row.includes('"event":"train.share-unread"'));
    for (let i = 0; i < 10; i++) await share(ENDS_01, t0 + 30 * MIN); // not-policy: exercise the requested ten-answer boundary
    checks.tenUnreadNoAlarm = unreadRows().length === 0;
    await share(ENDS_01, t0 + 30 * MIN); // not-policy: synthetic round time
    checks.elevenUnreadOneAlarm = unreadRows().length === 1 && JSON.parse(unreadRows()[0]!).count === 11; // not-policy: exercise the requested eleven-answer boundary

    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    ctx.recorder.event('land.system-first', { checks, first99, first01, protectedNow, early, whileRunning, whileQueued, whileMerging, quiet, ready, fresh, off99, off01, eightOwn, unread, printed });
    return failed.length === 0
      ? { ok: true }
      : { ok: false, reason: `system-first differs: ${failed.join(', ')}`, diff: JSON.stringify({ checks, first99, first01, protectedNow, early, whileRunning, whileQueued, whileMerging, quiet, ready, fresh, freshReady, off99, off01, landed: landedOff.merged, eight: rode.merged, unread, printed, quietPrinted, pool }) };
  },
}];
