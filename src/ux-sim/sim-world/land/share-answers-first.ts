// SHARE-ANSWERS-FIRST. The hand line asks whose a pull request is and hangs up after 20 seconds. On 12-31, with the system's share at 100, the question
// also ordered the check at the desk, which took up to 37 seconds: no answer, and neither line landed the pull request. Now the answer comes from what is
// kept, the order is given afterwards by a process of its own, and a desk that never answers holds nobody for good. What is refused stays refused.
// Real: the share command, systemTakes, the hand-back book, the desk store, the train ledger, the merge step. Given: GitHub's list, the clock, a desk that stands.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { deskRoot, liveDeskStore } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';

const MIN = 60_000, T0 = 1_700_000_000_000, SET = 20, ONE = 51001, TWO = 51002, PROTECTED = 51050, EMPTY = 51060, CLOSED = 51070, LAST = 51099;
const FILES = { [ONE]: 'docs/notes/one.md', [TWO]: 'docs/notes/two.md', [PROTECTED]: 'src/vault/open.ts', [EMPTY]: 'docs/notes/empty.md', [CLOSED]: 'docs/notes/closed.md', [LAST]: 'docs/notes/last.md' };

async function place(root: string) {
  mkdirSync(root, { recursive: true });
  const w = await world(root, '100', FILES), said: string[] = [], ordered: string[] = [];
  await w.set('system_share_pct', '100'); await w.set('system_lands.named', 'docs,tests'); await w.set('system_lands.hand_back_min', String(SET));
  let clock = T0;
  const cli = (measure?: (asked: string[]) => void) => { const c = new Command(); registerLandTrainCommand(c, { paths: () => w.paths, print: x => { said.push(x); }, now: () => clock, ...(measure ? { measure } : {}) }); return c; };
  /** what the hand line reads: the second word, and the rest */
  const ask = async (pr: number, minute: number) => { said.length = 0; clock = T0 + minute * MIN; await cli(asked => { ordered.push(...asked); }).parseAsync(['train', 'share', `${pr}@${w.heads.get(pr)}`], { from: 'user' }); return said.join('\n').replace(`${pr} `, ''); };
  /** the process that comes after the answer */
  const measure = async (asked: string[]) => { said.length = 0; await cli().parseAsync(['train', 'share', '--measure', ...asked], { from: 'user' }); return said.length; };
  const checks = () => liveDeskStore(w.paths.stateRoot).list('cheap-check-').map(j => Number(j.params.pr));
  const event = (row: Record<string, unknown>) => appendFileSync(w.paths.ledgerFile, JSON.stringify({ at: new Date(T0).toISOString(), ...row }) + '\n');
  return { w, ask, measure, checks, ordered, event };
}

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  // the desk never comes to it: the system's until the set time, then the hand line's; the question itself ordered nothing
  'DESK-STANDS': async root => { const p = await place(root); const got = [await p.ask(ONE, 0), await p.ask(ONE, SET - 1), p.checks().length, p.ordered.length, (await p.ask(ONE, SET)).split(' ')[0], (await p.ask(ONE, SET + 1)).split(' ')[0]];
    return JSON.stringify(got) === JSON.stringify(['system', 'system', 0, 2, 'hand', 'hand']) || got; },
  // the order given afterwards is the same order, says nothing to the hand line, and is not given twice
  'ORDERED-AFTERWARDS': async root => { const p = await place(root); await p.ask(ONE, 0); const words = await p.measure(p.ordered), first = p.checks(); const next = await p.ask(ONE, 2);
    const got = [words, first, next, p.ordered.length, readFileSync(p.w.paths.ledgerFile, 'utf8').includes('"train.desk-asked"')]; return JSON.stringify(got) === JSON.stringify([0, [ONE], 'system', 1, true]) || got; },
  // the desk's files cannot be read at all: twice the set time, and then the hand line's; never «unread» for good
  'DESK-UNREADABLE': async root => { const p = await place(root), jobs = join(deskRoot(p.w.paths.stateRoot), 'jobs'); if (existsSync(jobs)) renameSync(jobs, `${jobs}.away`); mkdirSync(dirname(jobs), { recursive: true }); writeFileSync(jobs, 'no folder');
    const got = [await p.ask(ONE, 0), await p.ask(ONE, 2 * SET - 1), (await p.ask(ONE, 2 * SET)).split(' ')[0]]; return JSON.stringify(got) === JSON.stringify(['system', 'system', 'hand']) || got; },
  // a merge under way is never given to the second line, however late, and a ledger that cannot be read gives nothing either
  'MERGE-UNDER-WAY': async root => { const p = await place(root); await p.ask(ONE, 0); p.event({ event: 'train.merge-start', pr: ONE, head: p.w.heads.get(ONE) }); const during = await p.ask(ONE, 5 * SET);
    await p.ask(TWO, 0); appendFileSync(p.w.paths.ledgerFile, `{"pr":${TWO}, torn\n`); const torn = (await p.ask(TWO, 5 * SET)).split(' ')[0];
    return (during === 'system' && torn === 'unread') || [during, torn]; },
  // what a person lands is told at once, as before
  'PROTECTED': async root => { const p = await place(root), got = await p.ask(PROTECTED, 0); return (got.startsWith('hand ') && !p.ordered.length) || got; },
  // a closed one, by the shared list; one that changes no file; a number newer than the list, or no list, is asked in full
  'NOTHING-TO-LAND': async root => { const p = await place(root), file = snapshotPath(p.w.paths.stateRoot, { slug: /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(p.w.paths.repo)?.[1] ?? null, cwd: p.w.paths.repo });
    const noList = await p.ask(CLOSED, 0);
    const list = (prs: number[]) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(), prs: prs.map(number => ({ number, headRefOid: p.w.heads.get(number), headRefName: `b${number}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `Sim #${number}`, author: { login: 'sim' }, labels: [], changedFiles: 1, files: [{ path: FILES[number as keyof typeof FILES] }], createdAt: '', updatedAt: '' })) })); };
    list([ONE, EMPTY, LAST]); const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: p.w.paths.repo, encoding: 'utf8' }).trim();
    p.w.heads.set(EMPTY, git('commit-tree', `${p.w.main()}^{tree}`, '-p', p.w.main(), '-m', 'a line and its removal'));
    const closed = await p.ask(CLOSED, 1), empty = await p.ask(EMPTY, 1), open = await p.ask(ONE, 1); list([ONE]); const newer = await p.ask(LAST, 1);
    const got = [noList, closed.slice(0, 12), empty.slice(0, 20), open, newer]; return JSON.stringify(got) === JSON.stringify(['system', 'hold closed:', 'hold nothing to land', 'system', 'system']) || got; },
};

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, run]) => ({
  id: `SHARE-ANSWERS-FIRST-${name}`, title: `The hand line always hears whose a pull request is: ${name}`,
  async run(ctx) { const r = await run(join(ctx.universeRoot, name)); return r === true ? { ok: true } : simWorldFailure(`SHARE-ANSWERS-FIRST-${name}`, JSON.stringify(r)); },
}));
