// HAND-BACK. S: the hand line leaves the system's share alone and the system stands still. Q: does landing stop with it? It did: 0 in 70 minutes (12-24).
// A: twenty minutes after the hand line had a PR ready, forty while the desk measures it, it takes it back, says why, and the system never lands that head; a new head is the system's again.
// Real: the hand line's question, the share, the queue, the merge step, the ledger of values. Given: GitHub's answer, the check, the land command.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { systemTakes } from '../../../land-graph/train/live.js';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const DOC = 50504, TEST = 50505, HAND = 50510, MIN = 60_000;
async function run(root: string) {
  const w = await world(root), t = Date.now(), ledgerFile = w.paths.ledgerFile;
  const ask = (pr: number, min: number) => systemTakes(w.paths, pr, w.heads.get(pr)!.slice(0, 12), { ledgerFile, now: t + min * MIN });
  const rows = () => existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8').split('\n').filter(l => l.includes('train.handed-back')).map(l => { const r = JSON.parse(l) as Record<string, unknown>; return [r.pr, r.waitedMs, String(r.why).replace(/cheap-check-\w+/, 'its check')]; }) : [];
  const got: Record<string, unknown> = { first: ask(DOC, 0), early: ask(DOC, 19), onlyLooked: systemTakes(w.paths, TEST, w.heads.get(TEST)!), stillMeasured: ask(DOC, 39), late: ask(DOC, 40), again: ask(DOC, 41), handsOwn: ask(HAND, 0) };
  got.rows = rows();
  // the system comes back: it lands the PR that is still its own and leaves the one handed back
  const r = await serve(w, [DOC, TEST]); got.landed = r.merged;
  await w.set('system_lands.named', 'docs,tests,other'); w.push(DOC, 'a new head'); got.newHead = ask(DOC, 50);
  // the worker stands: a PR came into its queue and no train left for ten minutes, so the hand line's first question is enough. A train ends that.
  const say = (event: string, min: number, pr = 1) => appendFileSync(ledgerFile, JSON.stringify({ at: new Date(t + min * MIN).toISOString(), event, pr }) + '\n');
  const queue = (text: string) => { const file = landTrainQueuePath(w.paths.stateRoot, {}); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  queue('1|p1\n'); w.push(TEST, 'one more'); say('train.take', 100); say('train.green-intake', 101); got.nineMinutes = ask(TEST, 110);
  say('train.take', 111); got.trainLeft = ask(TEST, 115); w.push(TEST, 'and one more'); say('train.green-intake', 116);
  // what came in has left the queue again, or stands parked: no train is missing
  queue(''); got.emptyQueue = ask(TEST, 126); queue('1|parked: repair-lane\n'); got.parkedOnly = ask(TEST, 126);
  say('train.green-intake', 125, 2); queue('2|p1\n'); got.newOneCame = ask(TEST, 126);
  queue('1|p1\n2|p1\n'); got.stands = ask(TEST, 126); got.why = rows().at(-1)![2];
  // it left with a train: its minutes are over and it stays aboard, until the train is done with it or its worker said nothing for twenty minutes
  const cars = (event: string, min: number, name: string) => appendFileSync(ledgerFile, JSON.stringify({ at: new Date(t + min * MIN).toISOString(), event, [name]: [7, TEST] }) + '\n'); queue('');
  w.push(TEST, 'a third'); ask(TEST, 200); cars('train.take', 235, 'prs'); got.aboard = [ask(TEST, 241), ask(TEST, 254), ask(TEST, 255)];
  w.push(TEST, 'a fourth'); ask(TEST, 300); cars('train.take', 335, 'prs'); cars('train.serve-done', 338, 'cars'); got.leftIt = ask(TEST, 341);
  // a land hold stands: nobody may land it, so its minutes start when the hold ends
  const hold = (reason: string | null) => { const file = join(w.paths.stateRoot, 'land-graph', 'holds.json'); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(reason ? { [TEST]: { reason, by: 'OP', at: new Date(t).toISOString() } } : {})); };
  w.push(TEST, 'a fifth'); ask(TEST, 400); hold('DIRECTOR reads first'); got.held = [ask(TEST, 430), ask(TEST, 460)]; hold(null); got.released = [ask(TEST, 461), ask(TEST, 499), ask(TEST, 500)];
  // the worker changes its version: that is no standing still, and ten minutes after it is
  w.push(TEST, 'a sixth'); say('train.green-intake', 601); say('train.upgrade-restart', 609); say('train.green-intake', 610); queue('1|p1\n'); got.newVersion = [ask(TEST, 612), ask(TEST, 620)];
  w.push(TEST, 'a seventh'); say('train.take', 700); say('train.green-intake', 701); say('train.upgrade-restart', 709); got.stoodBefore = [ask(TEST, 718), ask(TEST, 719)]; queue('');
  await w.set('system_lands.hand_back_min', '0'); got.off = [ask(DOC, 51), ask(DOC, 999)];
  return got;
}
const WANT = { first: '', early: '', onlyLooked: '', stillMeasured: '', late: 'person: the system may not land handed-back', again: 'person: the system may not land handed-back', handsOwn: 'shadow: the hand line lands this PR (system share 10%)',
  rows: [[DOC, 40 * MIN, 'train.desk-asked: its check queued']], landed: String(TEST), newHead: '',
  nineMinutes: '', trainLeft: '', emptyQueue: '', parkedOnly: '', newOneCame: '', stands: 'person: the system may not land handed-back', why: 'no train left for 10 minutes while a PR was in the queue', aboard: ['', '', 'person: the system may not land handed-back'], leftIt: 'person: the system may not land handed-back', held: ['', ''], released: ['', '', 'person: the system may not land handed-back'], newVersion: ['', 'person: the system may not land handed-back'], stoodBefore: ['', 'person: the system may not land handed-back'], off: ['', ''] };
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'HAND-BACK-AFTER-TWENTY-MINUTES', title: 'A PR the system does not land in twenty minutes is the hand line\'s, once and with the reason', async run(ctx) {
  const got = await run(ctx.universeRoot); ctx.recorder.event('land.hand-back', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the hand-back differs', diff: JSON.stringify({ got, want: WANT }) };
} }];
