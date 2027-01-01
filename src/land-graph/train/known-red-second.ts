// WAITING-RED-IS-ASKED. S: a red test of main that one server saw waits for a second one before it becomes a repair. C: nobody asked a second one; it came
// only when the check of another pull request happened to run the same test elsewhere (12-31: 813 waited, 116 of them longer than a day). Q: who answers for
// the rest? A: the oldest go to another server in one check of a few test files, after every check of a pull request. Green ends the row as unsteady, red
// lets its one repair go, and a test that could not be run three times is named.
// Observation: land-graph/known-red-second.json (waiting, older than a day, what ended how on each day). Recovery: a check that gives no answer is one try.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { liveTrainRepo } from '../../kit/host-paths/live.js';
import { submit, TERMINAL, type DeskStore, type Job } from '../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import { validCheapReceipt } from '../../kit/gate-desk/cheap-check.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { reportTests } from './known-tests.js';

const FILE = /^(\S+\.test\.[cm]?[jt]sx?) > /u, TRIES = 3, HOUR = 3_600_000; // not-policy: after three servers a person reads the name
interface Waiting { testId: string; goalId: string; firstSeen: string; waits?: string; closed?: string }
interface Asked { key: string; regate: string; at: string; rows: { goalId: string; testId: string }[] }
type Day = { asked: number; green: number; red: number; unable: number };
export interface SecondBook { at?: string; waiting?: number; older_than_24h?: number; open?: Asked; /** the servers that gave no answer, by goal */ tries: Record<string, string[]>; /** named: no server could run it */ unable: string[]; days: Record<string, Day> }
export const secondBookPath = (root: string): string => join(root, 'land-graph', 'known-red-second.json');

export function secondServerTick(root: string, now: Date, git: GitRun = gitAt(liveTrainRepo()), store: DeskStore = liveDeskStore(root)): SecondBook | null {
  const most = opsNumber('main-red.yaml#second_server_tests', root), known = join(root, 'land-graph', 'known-tests.json'), path = secondBookPath(root);
  if (!existsSync(known)) return null;
  const rows = (JSON.parse(readFileSync(known, 'utf8')) as { rows: Waiting[] }).rows.filter(r => !r.closed && r.waits !== undefined).sort((a, b) => a.firstSeen.localeCompare(b.firstSeen));
  const book: SecondBook = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { tries: {}, unable: [], days: {} };
  const day = (book.days[now.toISOString().slice(0, 10)] ??= { asked: 0, green: 0, red: 0, unable: 0 }), waits = new Set(rows.map(r => r.goalId));
  if (book.open) {
    const job = store.read(book.open.key), mine = job?.params.regate === book.open.regate;
    if (job && mine && !TERMINAL.has(job.status)) return save();   // it stands behind every check of a pull request, however long that takes
    const answers = job && mine && job.status === 'done' && job.host && validCheapReceipt(job) ? knownAnswers(job) : null, host = mine ? job?.host : undefined;
    for (const { goalId, testId } of book.open.rows) {
      const said = answers?.[testId];
      if (said === 'pass' || said === 'fail') {
        day[said === 'pass' ? 'green' : 'red']++; delete book.tries[goalId];
        reportTests(root, 'second-server', now, [testId], undefined, undefined, host!, job!.params.head, undefined, said === 'pass');
      } else if (host && (book.tries[goalId] = [...(book.tries[goalId] ?? []), host]).length >= TRIES && !book.unable.includes(testId)) {
        // a check that never reached a server is no try
        book.unable.push(testId); day.unable++;
        console.log(`LAND known tests: no server could run ${testId} (${book.tries[goalId]!.join(', ')}). It waits for a person`);
      }
    }
    delete book.open;
  }
  for (const id of Object.keys(book.tries)) if (!waits.has(id)) delete book.tries[id];
  book.unable = book.unable.filter(t => rows.some(r => r.testId === t));
  const free = rows.filter(r => FILE.test(r.testId) && (book.tries[r.goalId]?.length ?? 0) < TRIES), first = free[0];
  if (first && most > 0) {
    // One that gave no answer goes alone: a file that ends the whole check takes no other down with it.
    const tried = (r: Waiting) => book.tries[r.goalId] ?? [], alone = tried(first).length > 0;
    const group = alone ? [first] : free.filter(r => r.waits === first.waits && !tried(r).length).slice(0, most);
    const avoid = [...new Set([first.waits!, ...tried(first)])].filter(Boolean).sort();
    const log = git(['log', '--first-parent', '-30', '--format=%H%x09%s', 'origin/main']), tip = log.status === 0 ? log.stdout.split('\n').map(l => l.split('\t')) : [];
    // The newest landed pull request names the check. Its main lies two commits back: landed-red-live.ts asks about the same head with the one before it.
    const i = tip.findIndex(([, title]) => /\(#\d+\)\s*$/u.test(title ?? '')), pr = i < 0 ? undefined : /\(#(\d+)\)\s*$/u.exec(tip[i]![1]!)![1], head = tip[i]?.[0], main = tip[i + 2]?.[0];
    if (pr && head && main) {
      const names = group.map(r => r.testId), only = ['known', ...new Set(names.map(n => FILE.exec(n)![1]!))].join(' ');
      const regate = `known-${createHash('sha256').update(JSON.stringify([names, avoid])).digest('hex').slice(0, 12)}`;
      const { job } = submit(store, loadJobKinds(), { kind: 'cheap-check', by: 'known-red', params: { pr, head, main, protocol: 'preland-importers-v1', only, regate, known: JSON.stringify(names),
        ...(avoid.length ? { avoid_hosts: avoid.join(','), avoid_reason: 'known-red: a second server' } : {}) } }, +now);
      // Another question about the same commit is there already: main moves every few minutes, and the next tick asks again.
      if (job.params.regate === regate) { book.open = { key: job.key, regate, at: now.toISOString(), rows: group.map(({ goalId, testId }) => ({ goalId, testId })) }; day.asked += group.length; }
    }
  }
  return save();

  function save(): SecondBook {
    const days = Object.fromEntries(Object.entries(book.days).sort(([a], [b]) => a.localeCompare(b)).slice(-14)); // not-policy: two weeks can be compared
    const next = { ...book, at: now.toISOString(), waiting: rows.length, older_than_24h: rows.filter(r => +now - Date.parse(r.firstSeen) > 24 * HOUR).length, days };
    writeJsonAtomic(path, next);
    return next;
  }
}

function knownAnswers(job: Job): Record<string, string> | null {
  try { const said = JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8')).known; return said && typeof said === 'object' ? said : null; } catch { return null; }
}
