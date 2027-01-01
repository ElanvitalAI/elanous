// CLASH-BEFORE-BOARDING (DIRECTOR 12-24 11:43).
// S: a GREEN PR waits hours in the queue while main moves. Q: what if main has changed the same lines by then? It took one of the 24 places the train looks
// at and was found out in the departure: 9 of 23 cars on 12-24 10:33 to 11:33, and 92 of the 280 PRs that could board at 11:40.
// A: the head is merged with today's main before it may board. One that clashes stands parked, with its files named, and the next PR takes the place. It is
// asked again after every hold backoff: a main that moved on, or a new head, brings it back by itself. Nothing is closed.
// Repair is asked for a few of them at a time, in the order of the pick (what must land first), because repair is the slower side.
// The same is asked before a new check is asked for a head whose GREEN main has overtaken (CLASH-BEFORE-A-NEW-CHECK): that check could only find the conflict.
// 세 얼굴: 관측 = the parked row's why, train.clash-repair / 판단 근거 = git's own merge of the two commits / 수복과 인계 = a repair goal for the first ones,
// and the departure still finds a clash this could not see.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { readSmartMergeReceipt } from '../smart-merge/body.js';
import { brokenByMerge, runFilesBrought } from './parse-before-land.js';
import { submitRepair, type Repair } from './regate-repair.js';

export const CLASH = 'clash-with-main';

/** The files in which this head and today's main contradict each other. null = none, or git cannot say, or a green smart merge of this very pair is on file. */
export function clashWithMain(paths: { stateRoot: string; repo: string }, pr: number, head: string): string[] | null {
  const run = gitAt(paths.repo), main = run(['rev-parse', '--verify', '-q', 'origin/main^{commit}']), tip = main.stdout.trim();
  if (main.status !== 0) return null;
  const tree = run(['merge-tree', '--write-tree', '--name-only', '--no-messages', tip, head]), files = tree.stdout.split('\n').slice(1).filter(Boolean);
  if (tree.status === 0) {   // no line clashes; the merged text can still be broken (MERGED-FILES-PARSE)
    const merged = tree.stdout.split('\n')[0]!.trim();
    try { const broken = [...runFilesBrought(run, tip, head, merged), ...brokenByMerge(run, tip, head, merged).map(b => `the merged file does not parse, ${b}`)]; return broken.length ? broken : null; }
    catch { return null; }   // asked again under the merge lock, and there no answer lands nothing
  }
  if (tree.status !== 1 || !files.length) return null;   // 1 with files = conflict; else a clean merge or an unreadable one, and the train finds out
  const solved = readSmartMergeReceipt(join(paths.stateRoot, 'land-graph'), pr, head);
  return solved?.main === tip && solved.verify?.checks === 'green' && typeof solved.patch === 'string' ? null : files;
}

type Book = Record<string, { head: string; at: number; failed?: true }>;
/** Asks repair for the first of these clashes, as long as fewer than `open` were asked in the last `hours`. A head is asked once, and again after `hours` if the ask itself failed; which of the asked ones
 *  starts first, and how many at a time, is the fleet's to say (CLASH-IS-ITS-OWN-CAUSE). An unreadable book asks nobody. */
export async function askClashRepairs(stateRoot: string, clashes: readonly Repair[], limits: { open: number; hours: number }, now: number,
  ledger: (row: Record<string, unknown>) => void, ask: typeof submitRepair = submitRepair): Promise<void> {
  const file = join(stateRoot, 'land-graph', 'train', 'clash-repairs.json');
  let book: Book;
  try { book = JSON.parse(readFileSync(file, 'utf8')) as Book; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return; book = {}; }
  for (const [pr, row] of Object.entries(book)) if (now - row.at >= (row.failed ? limits.hours * 3_600_000 : 7 * 86_400_000) || clashes.some(c => c.pr === Number(pr) && c.head !== row.head)) delete book[pr];
  const open = () => Object.values(book).filter(row => now - row.at < limits.hours * 3_600_000).length;   // one the fleet never began gives its turn on
  for (const clash of clashes) {
    if (book[clash.pr]) continue;
    if (open() >= limits.open) break;
    book[clash.pr] = { head: clash.head, at: now };
    writeJsonAtomic(file, book);   // before the ask: a crash can cost one, and never asks twice
    try { ledger({ event: 'train.clash-repair', pr: clash.pr, head: clash.head, id: (await ask(clash, stateRoot, now)).goalId, open: open() }); }
    catch (error) { book[clash.pr]!.failed = true; writeJsonAtomic(file, book); ledger({ event: 'train.clash-repair', pr: clash.pr, head: clash.head, error: String(error).slice(0, 200) }); }
  }
}
