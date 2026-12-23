// LEVER-STOPS-AFTER-THREE (CEO 12-23): the same lever is not pulled a fourth time for the same answer. The shipped lever table, authority
// and hook on a real prescription ledger; the lever bodies are stand-ins, since the scene is about which one is pulled.
//   NEXT    the room lever says «the jam is not room»: the rows wait for their owner's next tick, and after three the servers are measured again
//   REPAIR  the land lever has no other lever → one open repair goal per cause · the rows and the conductor's order close on it
//   REFUSED the goal door is shut → the row stays with its owner, and the next tick closes it once the door opens
//   REST    after the rest the lever is tried once more: it works → it is used again
//   OTHER   a lever that rests for one cause is still pulled for another: three swaps did not free held reviews, a dead reviewer is swapped
//   CUT     a lever was pulled and the tick died before its receipt → that result is taken back, and no other lever is pulled for the row
//   DUE     a row whose due is near does not wait for a third try: its goal opens at the first failure
//   In none of them does a row go to another owner or a mail go out.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { leverLogPath, subRxTick, type Lever } from '../../../kit/elan-organ/rx-sub-hook.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T03:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEVER-STOPS-AFTER-THREE', title: 'A lever rests after three failures',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'levers'), file = prescriptionsPath(root, 'tc'), said: string[] = [], goals: string[] = [];
    let landWorks = false, swapWorks = false, goalDoor = true;
    const lever = (name: string, works: () => boolean): Lever => () => { said.push(name); return { ok: works(), why: works() ? 'done' : 'not mine' }; };
    const levers = { 'gate-room-request': lever('room', () => false), 'closed-hosts-recheck': lever('recheck', () => true), 'land-repair-lane': lever('land', () => landWorks),
      'reviewer-swap': lever('swap', () => swapWorks), 'review-queued-refire': lever('refire', () => true) };
    const order = (id: string, actor: string, cause: string, min: number, due: number, door: string) => {
      appendRx(file, [rxRow({ id, elan: 'TC', kpi: 'waiting', symptom: `${cause} waits`, actor, door, due: at(due).toISOString(), verify: 'waiting <= 3', succession: ['COS', 'OP'] }, at(min), loadElanLedgerPolicy())]);
      return again(actor, min, id);
    };
    const tick = (actor: string, stage: string, cause: string, min: number, due = min + 60) => order(`tc:stage-jam:${stage}:${cause}@${at(min).toISOString()}`, actor, cause, min, due, 'd');
    const again = (actor: string, min: number, id: string) => {
      subRxTick({ stateRoot: root, actor, now: at(min), levers, organIds: ['tc'], repair: cause => {
        if (!goalDoor) throw Error('the board is busy');
        if (!goals.includes(cause)) goals.push(cause);
        return 'HEAL-FIX-' + cause.replace(/\W+/g, '-').toUpperCase();
      } });
      const r = readRx(file).filter(x => x.id === id).at(-1);
      return `${r?.status}:${r?.actor}`;
    };
    const room = [0, 10, 20, 30].map(min => tick('GATE-DESK', 'pregate', 'pregate-queue', min));
    const land = [0, 10, 20, 30, 40].map(min => tick('TRAIN-MANAGER', 'land', 'land-queue-jam', min));
    goalDoor = false;
    const shut = tick('TRAIN-MANAGER', 'land', 'land-queue-jam', 50), shutId = `tc:stage-jam:land:land-queue-jam@${at(50).toISOString()}`;
    goalDoor = true;
    const opened = again('TRAIN-MANAGER', 55, shutId);
    // the fourth room row found the other lever at its hourly cap; when its due comes near it closes on a goal
    again('GATE-DESK', 82, '-');
    landWorks = true;
    const rested = [tick('TRAIN-MANAGER', 'land', 'land-queue-jam', 90), tick('TRAIN-MANAGER', 'land', 'land-queue-jam', 95)];
    landWorks = false;
    const due = tick('TRAIN-MANAGER', 'land', 'land-merge-conflict', 100, 110);
    // the conductor's own orders: the lever fails three times for them too
    const conducted = [105, 115].map(min => order(`tc:conductor:land@${at(min).toISOString()}`, 'TRAIN-MANAGER', 'stage-land', min, min + 60, 'land-repair-lane'));
    again('TRAIN-MANAGER', 125, '-');
    // three failures, and one row whose pull worked but whose receipt was never written
    const wait = tick('REVIEW-LOOP', 'review', 'review-held', 120); again('REVIEW-LOOP', 125, '-'); again('REVIEW-LOOP', 126, '-');
    swapWorks = true;
    const other = tick('REVIEW-LOOP', 'review', 'dead_reviewers', 128);
    const cutId = `tc:stage-jam:review:stage-review@${at(130).toISOString()}`;
    appendFileSync(leverLogPath(root, 'REVIEW-LOOP'), JSON.stringify({ at: at(119).toISOString(), rx: cutId, lever: 'reviewer-swap', result: 'pulled', why: 'swapped' }) + '\n');
    const cut = tick('REVIEW-LOOP', 'review', 'stage-review', 130);
    const last = readRx(file), seen = { room, land, shut, opened, rested, due, conducted, wait, other, cut, said, goals, mail: existsSync(join(root, 'msg/messages.db')),
      elsewhere: readFileSync(file, 'utf8').split('\n').filter(line => /"status":"(handoff|escalated)"/.test(line)).length, open: last.filter(r => r.status === 'open').length };
    ctx.recorder.event('levers', seen);
    const T = 'TRAIN-MANAGER', wait3 = (a: string, end: string) => [`open:${a}`, `open:${a}`, `${end}:${a}`], n = (name: string, k: number) => Array<string>(k).fill(name);
    const wanted: typeof seen = {
      room: [...wait3('GATE-DESK', 'done'), 'open:GATE-DESK'], land: [...wait3(T, 'carded'), `carded:${T}`, `carded:${T}`], shut: `open:${T}`, opened: `carded:${T}`,
      rested: [`done:${T}`, `done:${T}`], due: `carded:${T}`, conducted: [`open:${T}`, `open:${T}`], wait: 'open:REVIEW-LOOP', other: 'done:REVIEW-LOOP', cut: 'done:REVIEW-LOOP',
      said: [...n('room', 3), ...n('recheck', 2), ...n('land', 3), 'room', ...n('land', 2 + 1 + 3), ...n('swap', 3), 'refire', 'swap'],
      goals: [`${T} land-queue-jam`, 'GATE-DESK pregate-queue', `${T} land-merge-conflict`, `${T} stage-land`], mail: false, elsewhere: 0, open: 0 };
    const wrong = (Object.keys(wanted) as (keyof typeof wanted)[]).filter(k => JSON.stringify(seen[k]) !== JSON.stringify(wanted[k]));
    return wrong.length ? { ok: false, reason: `not as expected: ${wrong.join(', ')}`, diff: JSON.stringify(seen) } : { ok: true };
  },
}];
