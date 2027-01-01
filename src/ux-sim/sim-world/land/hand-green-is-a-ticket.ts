// HAND-GREEN-IS-A-TICKET. S: the hand line had measured a PR GREEN, and the system measured it again from the start: 237 times in four hours of 12-24, 23 minutes
// each in the middle. Q: does the system land on that GREEN, and on nothing weaker? A: with the check program's result file for this very head, young, the
// review clear, main still on the PR's files, and no file a person lands.
// Real: the kept result, the intake, the queue file, boarding, the individual lane with its live check, the merge lock. Given: the result file, reviews, the merge command.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askHandBack } from '../../../land-graph/train/hand-back.js';
import { deskTickets } from '../../../land-graph/train/desk-ticket.js';
import { handEvidenceDir, handGreens, noteHandCompare, noteTicketCause, saveHandGreen } from '../../../land-graph/train/hand-green.js';
import { liveHandGreens } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';
import { serve } from './canary-doors.js';
import { desk as anyDesk } from './system-measures-its-share.js';

const DOC = 50504, GATE = 50508, TEST = 50505, MIN = 60_000;
type World = Awaited<ReturnType<typeof anyDesk>>;
/** At HQ the reviews lie beside the train's state. */
const desk: typeof anyDesk = async (...a) => { const w = await anyDesk(...a); symlinkSync(join(w.dir, 'config', 'review-results'), join(w.paths.stateRoot, 'review-results')); return w; };
/** The hand line's check program ends `age` minutes ago and leaves its file. */
function hand(w: World, pr: number, o: { age?: number; in?: string; line?: (line: string) => string } = {}): string | undefined {
  mkdirSync(handEvidenceDir(w.paths.stateRoot), { recursive: true });
  const file = join(o.in ?? handEvidenceDir(w.paths.stateRoot), `remote-${pr}.out`), head = w.heads.get(pr)!, at = new Date(Date.now() - (o.age ?? 0) * MIN);
  const line = `${pr} ${head.slice(0, 12)} GREEN ratchet=0 iso=0 changed=skip newfail=0 nt=0 [pe=0] [mem0 57G] [remote sim-spot 176s] [main ${w.main()}]\n`;
  writeFileSync(file, (o.line ?? (l => l))(line)); utimesSync(file, at, at);
  return saveHandGreen(w.paths.stateRoot, { pr, head, source: 'sim', evidence: file });
}
/** What the system does now: who boards, what it merges, how many checks it has asked the desk for. */
async function now(w: World, pr = DOC) { const boarded = await w.board(), r = await serve(w, [], { again: true, lane: 'desk' }); return [boarded, r.merged, w.jobs(pr).length, r.has('individual.landed', pr)]; }
/** Hand GREENs the desk measured again, each with its own answer. `said` = measured, wrong, conflicts, unmeasured, stopped, and whether DOC's GREEN is a ticket. */
function compares(w: World) {
  w.ask(TEST); w.ends(TEST, 1); const like = w.jobs(TEST)[0]!, main = w.main(), jobs = join(w.paths.stateRoot, 'gate-desk', 'jobs'), dir = handEvidenceDir(w.paths.stateRoot);
  return {
    add(pr: number, answer: 'green' | 'red' | 'conflict' | 'none', ageSec = 0) {
      const head = String(pr).repeat(8), file = join(dir, `${pr}.out`), at = new Date(Date.now() - ageSec * 1000), key = `cheap-check-${pr}`, receiptPath = join(w.dir, `${key}.json`), rc = answer === 'green' ? 0 : 1;
      mkdirSync(dir, { recursive: true }); writeFileSync(file, `${pr} ${head.slice(0, 12)} GREEN ratchet=0 iso=0 changed=0 newfail=0 nt=1 [remote sim-spot 9s] [main ${main}]\n`); utimesSync(file, at, at);
      writeFileSync(join(jobs, `${key}.json`), JSON.stringify({ ...like, key, params: { ...like.params, pr: String(pr), head }, ...(answer === 'none' ? { status: 'failed', result: undefined } : { result: { ...like.result, rc, receiptPath } }) }));
      writeFileSync(receiptPath, JSON.stringify({ key, attempt: like.attempt, head, main: like.params.main, rc, verdict: rc ? 'RED' : 'GREEN', failures: answer === 'conflict' ? ['merge conflict'] : rc ? ['src/a.test.ts > adds'] : [] }));
      saveHandGreen(w.paths.stateRoot, { pr, head, source: 'sim', evidence: file }); noteHandCompare(w.paths.stateRoot, pr, head, key);
    },
    /** Time goes by for what is written down. */
    age(ms: number) {
      const kept = join(w.paths.stateRoot, 'land-graph', 'hand-greens'), stop = join(w.paths.stateRoot, 'land-graph', 'hand-greens-stop.json');
      for (const file of [...readdirSync(kept).map(f => join(kept, f)), stop]) { const row = JSON.parse(readFileSync(file, 'utf8')) as { at: number }; writeFileSync(file, JSON.stringify({ ...row, at: row.at - ms })); }
    },
    said() { const hands = liveHandGreens(w.paths), c = hands.compared(); return [c.measured, c.wrong.length, c.conflicts, c.unmeasured, c.stopped, !!hands.ticket(DOC, w.heads.get(DOC)!)]; },
  };
}
const LANDS = [[DOC], String(DOC), 0, true], STAYS = [[], '', 0, false];

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  lands: async root => { const w = await desk(root); return [hand(w, DOC), await now(w)]; },
  /** Handed back after 41 minutes, then measured by the hand line: the system's again, and its open question at the desk holds nothing up. */
  async handedBack(root) { const w = await desk(root), asked = [w.ask(DOC) === '', w.ask(DOC, 41) === '']; hand(w, DOC); const [boarded, merged, , landed] = await now(w); return [asked, boarded, merged, landed]; },
  /** No result file of the program: what is wrong is said, and nobody boards. */
  async noResult(root) {
    const w = await desk(root), other = 'f'.repeat(12), head = w.heads.get(DOC)!.slice(0, 12);
    const said = [(l: string) => l.replace('GREEN', 'RED'), (l: string) => l.replace('newfail=0', 'newfail=1'), (l: string) => l.replace(head, other), (l: string) => l.replace(/\[remote.*?\] /, ''), (l: string) => l + l, () => '',
      (l: string) => l.replace('[pe=0]', '[pe=0] [types=new 2 21s]')].map(line => hand(w, DOC, { line }));
    return [said, saveHandGreen(w.paths.stateRoot, { pr: DOC, head: w.heads.get(DOC)!, source: 'sim', evidence: join(w.dir, 'none') }), await now(w)];
  },
  tooOld: async root => { const w = await desk(root); hand(w, DOC, { age: 31 }); return now(w); },
  mainOnItsFile: async root => { const w = await desk(root); hand(w, DOC); w.clash(DOC); return now(w); },
  otherHead: async root => { const w = await desk(root); hand(w, DOC); w.push(DOC, 'a new head'); w.review(DOC, 'pass'); return now(w); },
  /** The review is not clear: it waits. When it is, the same GREEN boards. */
  async review(root) { const w = await desk(root); w.review(DOC, 'fail'); hand(w, DOC); const before = await now(w); await Bun.sleep(5); w.review(DOC, 'pass'); return [before, await now(w)]; },
  /** The gate's own policy is measured again by the desk, as before. */
  gateFile: async root => { const w = await desk(root, false, { [GATE]: 'graphs/policies/land-train.yaml' }); return [hand(w, GATE), await now(w, GATE)]; },
  /** The desk found this head RED: the hand line's GREEN does not lift that. */
  deskRed: async root => { const w = await desk(root); w.ask(DOC); w.ends(DOC, 1); hand(w, DOC); return now(w); },
  /** The same file, but not where the check program leaves its results. */
  elsewhere: async root => { const w = await desk(root); return [(hand(w, DOC, { in: w.dir }) ?? '').startsWith('the file is not in '), await now(w)]; },
  /** The desk's GREENs do not land alone, and its RED still stands. */
  deskRedOff: async root => { const w = await desk(root); w.ask(DOC); w.ends(DOC, 1); await w.set('freshness.desk_green_lands_min', '0'); hand(w, DOC); return now(w); },
  /** The hand line landed the PR: its result is not read again. */
  async landedGoes(root) { const w = await desk(root); hand(w, DOC); const kept = join(w.paths.stateRoot, 'land-graph', 'hand-greens', `${DOC}-${w.heads.get(DOC)}.json`), before = existsSync(kept); 
    spawnSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', `One line (#${DOC})`], { cwd: w.paths.repo }); spawnSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.paths.repo });
    const boarded = await w.board(); return [before, boarded, existsSync(kept)]; },
  /** Of the ones measured again only a RED of the PR's own is wrong: a conflict with main and a check without a result are counted apart. (What main has red too, the
   *  desk's check has taken out before it answers.) */
  async apart(root) {
    const w = await desk(root), c = compares(w); hand(w, DOC); for (let i = 0; i < 4; i++) { c.add(60010 + i, 'conflict'); c.add(60020 + i, 'none'); } c.add(60030, 'green'); c.add(60031, 'red'); c.add(60032, 'red');
    return [c.said(), await w.board()];
  },
  /** The third wrong one of twenty stops them all, and two days later it still does. Its end: sixty newer ones without a wrong one, counted anew after a wrong one. */
  async stops(root) {
    const w = await desk(root), c = compares(w), out: unknown[] = []; hand(w, DOC);
    for (let i = 0; i < 3; i++) c.add(60000 + i, 'red', 600 - i); out.push(c.said()); c.age(2 * 86_400_000); hand(w, DOC); out.push(c.said());
    for (let i = 0; i < 59; i++) c.add(61000 + i, 'green', 500 - i); out.push(c.said()); c.add(61060, 'red', 400); out.push(c.said());
    for (let i = 0; i < 59; i++) c.add(62000 + i, 'green', 300 - i); out.push(c.said()); c.add(62060, 'green', 200); out.push(c.said());
    return out;
  },
  /** The note of the stop is damaged, or cannot be written at all: no ticket, and the line goes on (the desk measures and lands). Sixty newer good ones end it. */
  async damagedStop(root) {
    const w = await desk(root), c = compares(w), stop = join(w.paths.stateRoot, 'land-graph', 'hand-greens-stop.json'), events = () => (existsSync(w.paths.ledgerFile) ? readFileSync(w.paths.ledgerFile, 'utf8').match(/train\.tickets-\w+/g) : null) ?? [], out: unknown[] = []; hand(w, DOC);
    mkdirSync(stop, { recursive: true }); out.push(c.said(), w.ask(DOC), await w.board(), events()); rmSync(stop, { recursive: true });   // a folder in its place: not to be read, not to be written
    writeFileSync(stop, '{"at": 17'); const old = new Date(Date.now() - 600_000); utimesSync(stop, old, old); out.push(c.said(), w.ask(DOC), await w.board(), events());
    for (let i = 0; i < 60; i++) c.add(63000 + i, 'green', 300 - i); out.push(c.said(), await w.board(), events());
    return out;
  },
  /** Or every wrong one has its cause and a fix that is on main. */
  async causes(root) {
    const w = await desk(root), c = compares(w), git: Parameters<typeof noteTicketCause>[1] = args => { const r = spawnSync('git', args, { cwd: w.paths.repo, encoding: 'utf8' }); return { status: r.status, stdout: r.stdout }; }; hand(w, DOC);
    const note = (pr: number, fix = w.main(), why = 'it left a test out') => noteTicketCause(w.paths, git, { pr, why, fix }) ?? 'taken', early = note(60000);
    for (let i = 0; i < 3; i++) c.add(60000 + i, 'red', 9 - i); c.said();
    return [early, note(60009), note(60000, 'f'.repeat(40)), note(60000, w.main(), ' '), note(60000), note(60001), c.said(), note(60002), c.said()];
  },
  /** ONE-LOOK-ONE-LIMIT: a look reads the age limit once, however many results are kept (12-29: once for each of 2,000, and the landing worker stood). */
  async oneLimit(root) {
    const w = await desk(root), c = compares(w), { stateRoot, ledgerFile, repo } = w.paths, git: Parameters<typeof noteTicketCause>[1] = args => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); return { status: r.status, stdout: r.stdout }; };
    hand(w, DOC);
    for (let i = 0; i < 12; i++) { c.add(63000 + i, 'green', i); askHandBack(stateRoot, ledgerFile, 63000 + i, String(63000 + i).repeat(8), 60); }
    let asked = 0; const limit = () => { asked++; return 60 * MIN; }, hands = handGreens(w.paths, git, limit).scan(0).map(r => r.pr), byHand = asked;
    asked = 0; const desks = deskTickets(stateRoot, limit).scan(0).length;
    return [hands, byHand, desks, asked];
  },
  off: async root => { const w = await desk(root); await w.set('freshness.hand_green_lands_min', '0'); hand(w, DOC); return now(w); },
};
const WANT: Record<string, unknown> = {
  lands: [null, LANDS], handedBack: [[true, false], [DOC], String(DOC), true],
  noResult: [['the result is not a clean GREEN', 'the result is not a clean GREEN', 'the result is of another head', 'the result does not name its server, its time and its main', 'the file has more than one result', 'the file has no result of this PR', 'the result has new type errors'], 'no result file', STAYS],
  tooOld: STAYS, mainOnItsFile: STAYS, otherHead: STAYS, review: [STAYS, LANDS], gateFile: [null, STAYS], deskRed: [[], '', 1, false], elsewhere: [true, STAYS], deskRedOff: [[], '', 1, false], landedGoes: [true, [], false],
  apart: [[3, 2, 4, 4, false, true], [DOC]],
  stops: [[3, 3, 0, 0, true, false], [0, 3, 0, 0, true, false], [59, 3, 0, 0, true, false], [0, 4, 0, 0, true, false], [59, 4, 0, 0, true, false], [20, 0, 0, 0, false, true]],
  damagedStop: [[0, 0, 0, 0, true, false], '', [], [], [0, 0, 0, 0, true, false], '', [], ['train.tickets-stopped'], [20, 0, 0, 0, false, true], [DOC], ['train.tickets-stopped', 'train.tickets-on']],
  oneLimit: [[DOC], 1, 12, 1],
  causes: ['the tickets are not stopped', '#60009 is not one of the wrong ones: #60002 #60001 #60000', 'the fix is not on main', 'no cause given', 'taken', 'taken', [0, 3, 0, 0, true, false], 'taken', [0, 0, 0, 0, false, true]], off: STAYS,
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'HAND-GREEN-IS-A-TICKET', title: 'The system lands on the hand line\'s own GREEN without a second check, and on nothing weaker', async run(ctx) {
  const got: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(CASES)) got[name] = JSON.parse(JSON.stringify(await run(join(ctx.universeRoot, name)).catch(e => String(e).slice(0, 200))));
  ctx.recorder.event('land.hand-green', got);
  const wrong = Object.keys(WANT).filter(k => JSON.stringify(got[k]) !== JSON.stringify(WANT[k]));
  return wrong.length ? { ok: false, reason: `not as said: ${wrong.join(', ')}`, diff: JSON.stringify(Object.fromEntries(wrong.map(k => [k, { got: got[k], want: WANT[k] }]))) } : { ok: true };
} }];
