/**
 * SIM-NOTES-ASKED-TOGETHER: the sim summaries that a PR's text and comments carry (JUDGE-MAIN-RED-NOT-BLOCKING ③), read before the round's first question.
 * S: 12-29 — every round asked `gh pr view` once for each PR whose answer was older than 30 minutes: 449 programs, 65 s, and the whole kept file was read
 *    and written again for each of them.
 * A: what the round needs is asked in groups. A PR that the group does not answer in full (it failed, or it has more comments than one page) is asked by
 *    itself at its turn, exactly as before. How old an answer may be did not change.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simSummariesInText, type SimSummaryIn } from '../requirement-judge/sim-evidence-receipts.js';
import { loadPrFactsCachePolicy } from './sign-cache.js';
import { writeTickRecord } from '../tick-clock/progress.js';

const GROUP = 25; // not-policy: PRs in one question; their texts and first hundred comments answer well inside the time limit
const ASK_MS = 30_000; // not-policy: the time limit of one question

export type NotesAsk = (args: string[], timeoutMs: number) => { readonly exitCode: number | null; readonly stdout: string };
interface Kept { readonly at: string; readonly summaries: SimSummaryIn[] }
interface Text { readonly body?: string | null }

/** `timeLeft` = how long a question may take now (0 = none may start). */
export function simNotes(home: string, now: Date, ask: NotesAsk, timeLeft: (upTo: number) => number | undefined,
  freshMin = loadPrFactsCachePolicy().simNotesFreshMin) {
  const file = join(home, 'pr-sim-comments.json');
  let kept: Record<string, Kept> | undefined;
  const all = () => (kept ??= (() => { try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Kept>; } catch { return {}; } })());
  const fresh = (pr: number) => { const row = all()[String(pr)]; return row && now.getTime() - Date.parse(row.at) < freshMin * 60_000 ? row : undefined; };
  const keep = (pr: number, texts: readonly Text[]) => { all()[String(pr)] = { at: now.toISOString(), summaries: texts.flatMap(t => simSummariesInText(t.body ?? '')) }; };
  const save = () => { try { mkdirSync(home, { recursive: true }); writeTickRecord(file, all()); } catch { /* cache only */ } };
  const askGroup = (prs: readonly number[]): void => {
    const time = timeLeft(ASK_MS);
    if (!time) return;
    const fields = prs.map(pr => `p${pr}:pullRequest(number:${pr}){number body comments(first:100){nodes{body} pageInfo{hasNextPage}}}`);
    const { stdout } = ask(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f',
      `query=query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${fields.join(' ')}}}`], time);
    let rows: Record<string, { number?: number; body?: string | null; comments?: { nodes?: Text[]; pageInfo?: { hasNextPage?: boolean } } } | null>;
    try { rows = (JSON.parse(stdout) as { data?: { repository?: typeof rows | null } }).data?.repository ?? {}; } catch { return; } // each is asked by itself
    for (const pr of prs) {
      const row = rows[`p${pr}`];
      if (row?.number === pr && typeof row.body === 'string' && Array.isArray(row.comments?.nodes) && row.comments.pageInfo?.hasNextPage === false) keep(pr, [row, ...row.comments.nodes]);
    }
    save();
  };
  return {
    /** The questions for these PRs, one for each group. Nothing is asked until one of them is called. */
    ahead(prs: Iterable<number>): Array<() => void> {
      const due = [...new Set(prs)].filter(pr => Number.isSafeInteger(pr) && pr > 0 && !fresh(pr));
      return Array.from({ length: Math.ceil(due.length / GROUP) }, (_, i) => () => askGroup(due.slice(i * GROUP, (i + 1) * GROUP)));
    },
    read(pr: number): SimSummaryIn[] {
      const row = fresh(pr);
      if (row) return row.summaries;
      const last = () => all()[String(pr)]?.summaries ?? [];
      const time = timeLeft(ASK_MS);
      if (!time) return last();
      const r = ask(['pr', 'view', String(pr), '--json', 'body,comments'], time);
      if (r.exitCode !== 0) return last();
      try { const j = JSON.parse(r.stdout) as Text & { comments?: Text[] }; keep(pr, [j, ...(j.comments ?? [])]); } catch { keep(pr, []); }
      save();
      return all()[String(pr)]!.summaries;
    },
  };
}
