// kit/customer-name-guard/squash-message — the land train writes the squash commit message itself (CUSTOMER-NAME-SCRUB).
// S: `gh pr merge --squash` without a message lets GitHub list every branch commit message in main's commit — a customer name in a
//    branch commit (#44156) reached main's history for good, and fixing a branch's messages means rewriting it (force push · banned).
// A: the message on main = PR title «(#N)» ⊕ one summary line from the PR body (dropped when it names a customer) ⊕ «칸: <cell>» ⊕
//    «PR: #N». Branch commit messages never reach main, so the message path leaks nothing by construction; the guard holds only on
//    the PR title and the added diff lines.
// Self-contained (node only · this folder): the land command runs it from `git archive origin/main` like the stale-base guard.
//   bun squash-message.ts --pr N --title-file f --body-file f [--names-file f] [--out-subject f --out-body f]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseDenylist, scanForNames } from './index.js';

const CELL = /^\s*(?:칸|cell)\s*[:：]\s*([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)\b/imu;

/** The first prose line of a PR body: not a heading, list marker, table, quote, code fence or HTML comment. */
function summaryLine(body: string): string | null {
  for (const raw of body.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || /^(#|[-*+]\s|\d+\.\s|\||>|```|<!--)/u.test(line)) continue;
    return line.replace(/\*\*([^*]+)\*\*/gu, '$1').replace(/\s+/gu, ' ');
  }
  return null;
}

export function trainSquashMessage(pr: { number: number; title: string; body?: string | null }, names: readonly string[]): { subject: string; body: string } {
  const body = pr.body ?? '';
  const summary = summaryLine(body);
  const clean = summary && !scanForNames({ title: summary, added: [] }, names).length ? summary : null;
  const cell = CELL.exec(body)?.[1] ?? null;
  const subject = /\(#\d+\)\s*$/u.test(pr.title) ? pr.title.trim() : `${pr.title.trim()} (#${pr.number})`;
  return { subject, body: [...(clean ? [clean, ''] : []), ...(cell ? [`칸: ${cell}`] : []), `PR: #${pr.number}`].join('\n') };
}

if (import.meta.main) {
  const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const pr = Number(arg('pr')); const titleFile = arg('title-file'); const bodyFile = arg('body-file');
  if (!Number.isInteger(pr) || pr <= 0 || !titleFile || !bodyFile) { console.error('usage: --pr N --title-file f --body-file f [--names-file f] --out-subject f --out-body f'); process.exit(2); }
  const title = readFileSync(titleFile, 'utf8').trim();
  if (!title) { console.error('empty PR title'); process.exit(3); }
  const namesFile = arg('names-file');
  const names = namesFile && existsSync(namesFile) ? parseDenylist(readFileSync(namesFile, 'utf8')) : [];
  const msg = trainSquashMessage({ number: pr, title, body: readFileSync(bodyFile, 'utf8') }, names);
  const outS = arg('out-subject'); const outB = arg('out-body');
  if (outS && outB) { writeFileSync(outS, msg.subject); writeFileSync(outB, msg.body); }
  else console.log(JSON.stringify(msg));
}
