/**
 * CUSTOMER-NAME-GUARD ratchet — no listed customer name in this change's added diff lines or the PR title.
 *
 * Same vocabulary and matcher as the land-time guard (src/kit/customer-name-guard · CUSTOMER-NAME-SCRUB): the name list is a
 * plain file OUTSIDE git (`<ELANOUS_STATE_DIR | ~/.elanous>/land-graph/customer-names.txt` · `#` comments · one name per line),
 * so no customer name is ever written into this repository. Every reported hit is a list index («customer #k»), never the name.
 * A missing or empty list = nothing to hold = GREEN (the operator's call, never a stop of every car).
 * PR title: env ELANOUS_PR_TITLE (pregate may pass it) → else `gh pr view --json title` for the current branch (best-effort;
 * no gh / no PR → title check skipped). Added lines: git diff --unified=0 of merge-base(RATCHET_BASE_REF |
 * ELANOUS_GATE_BASE_SHA | origin/main, HEAD) .. HEAD, only '+' hunk lines — comments are NOT exempt (a name in a comment still
 * lands in git; host-literals may spare comments, customer privacy may not).
 *
 *   bun scripts/ratchets/customer-name-guard-ratchet.ts                 # judge this worktree
 *   bun scripts/ratchets/customer-name-guard-ratchet.ts --base <ref>
 *   bun scripts/ratchets/customer-name-guard-ratchet.ts --list <path> --title <t> --diff <difffile>   # direct inputs (tests)
 * No merge-base reachable (shallow tarball) → says so and passes: the check needs a diff to judge.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseDenylist, scanForNames, type NameHit } from '../../src/kit/customer-name-guard/index.js';

export const ROOT = join(import.meta.dir, '..', '..');
export const LIST_PATH = join(process.env.ELANOUS_STATE_DIR || join(homedir(), '.elanous'), 'land-graph/customer-names.txt');

/** Added ('+') hunk lines of a `git diff --unified=0`, with the '+' kept so scanForNames filters additions itself. */
export function addedDiffLines(diff: string): string[] {
  const out: string[] = [];
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ') || line.startsWith('--- ') || line.startsWith('+++ ')) { inHunk = false; continue; }
    if (line.startsWith('@@ ')) { inHunk = true; continue; }
    if (inHunk && line.startsWith('+')) out.push('+' + line.slice(1));
  }
  return out;
}

export function prTitleFromEnvOrGh(cwd: string): string {
  const fromEnv = process.env.ELANOUS_PR_TITLE;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  try {
    return execFileSync('gh', ['pr', 'view', '--json', 'title', '--jq', '.title'], { cwd, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; } // no gh / no PR for this branch: the title check is skipped, added lines still judged
}

/** RED iff any listed name appears in the title or an added line. Labels are «customer #k» — never the name. */
export function customerNameOffenders(opts: { title: string; added: readonly string[]; namesText: string }): NameHit[] | 'no-list' {
  if (!existsSafe(opts.namesText)) return 'no-list';
  const names = parseDenylist(opts.namesText);
  if (!names.length) return 'no-list';
  return scanForNames({ title: opts.title, added: opts.added }, names);
}

function existsSafe(text: string): boolean { return text.trim().length > 0 || text.includes('#'); }

export function reasonLine(hits: readonly NameHit[]): string {
  return hits.map(h => `${h.where} ${h.label}`).join(' · ');
}

export function runCustomerNameRatchet(opts: { cwd?: string; base?: string; listPath?: string; title?: string; log?: (m: string) => void } = {}): number {
  const cwd = opts.cwd ?? ROOT; const log = opts.log ?? ((m: string) => console.log(m));
  const listPath = opts.listPath ?? LIST_PATH;
  let namesText: string;
  try { namesText = readFileSync(listPath, 'utf8'); }
  catch { log('customer-name-guard: no list — nothing to hold (pass)'); return 0; } // 목록 없으면 통과

  const title = opts.title ?? prTitleFromEnvOrGh(cwd);
  let added: string[] = [];
  if (opts.base) {
    added = addedDiffLines(execFileSync('git', ['diff', '--unified=0', '--no-color', '--no-ext-diff', opts.base, 'HEAD'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  } else {
    const ref = process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
    let base: string;
    try {
      const main = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${ref === 'origin/main' ? 'refs/remotes/origin/main' : ref}^{commit}`], { cwd, encoding: 'utf8' }).trim();
      base = execFileSync('git', ['merge-base', main, 'HEAD'], { cwd, encoding: 'utf8' }).trim();
    } catch { log('customer-name-guard: no merge-base reachable — nothing to judge (pass)'); return 0; }
    added = addedDiffLines(execFileSync('git', ['diff', '--unified=0', '--no-color', '--no-ext-diff', base, 'HEAD'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  }

  const hits = customerNameOffenders({ title, added, namesText });
  if (hits === 'no-list') { log('customer-name-guard: list empty — nothing to hold (pass)'); return 0; }
  if (!hits.length) { log('customer-name-guard: ok (no listed name in title or added lines)'); return 0; }
  log(`customer-name-guard: RED — ${reasonLine(hits)}`);
  return 1;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i > 0 && i + 1 < args.length ? args[i + 1] : undefined;
  };
  const list = flag('--list'); const title = flag('--title'); const diffFile = flag('--diff'); const base = flag('--base');
  const opts: Parameters<typeof runCustomerNameRatchet>[0] = {};
  if (list) opts.listPath = list;
  if (title !== undefined) opts.title = title;
  if (base) opts.base = base;
  if (diffFile && !title) opts.title = ''; // --diff path: direct diff lines, title judged only via --title
  if (diffFile) {
    const added = addedDiffLines(readFileSync(diffFile, 'utf8'));
    let namesText = '';
    try { namesText = readFileSync(list ?? LIST_PATH, 'utf8'); } catch { /* no-list below */ }
    const hits = customerNameOffenders({ title: opts.title ?? '', added, namesText });
    if (hits === 'no-list') { console.log('customer-name-guard: no list — nothing to hold (pass)'); process.exit(0); }
    if (!hits.length) { console.log('customer-name-guard: ok'); process.exit(0); }
    console.log(`customer-name-guard: RED — ${reasonLine(hits)}`);
    process.exit(1);
  }
  process.exit(runCustomerNameRatchet(opts));
}
