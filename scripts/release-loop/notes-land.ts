#!/usr/bin/env bun
// notes-land — RELEASE-DOCS-ZERO-CHANGE (0.4.10 · 12-10 · diag seat-state/OP/RELEASE-ARG-DIAG-1210.md row 4).
//
// S: the release countdown executor's `docs` step deploys the site from origin/main, but nothing in that executor ever put
//    `release/public/내부 문서 `<v>`` ⊕ its website/pages.json entry on main (the YAML graph's docs-land did; the step
//    table never had it). 0.4.7–0.4.10 shipped with deploy-pages «gh-pages 에서 바뀌는 파일 0» · rc 0 · no notes page.
// C: the approved public notes already exist (<release home>/notes-<v>-final.public.md — the file `publish` ships).
// Q: which step puts that file on main through the normal landing path, without a hand PR?
// A: this script — on origin/main already → done (idempotent); else a branch `release-docs/<v>` from origin/main with the
//    notes page and its registry entry, pushed, one PR opened (or the open one reused), then wait for main up to --wait-min.
//    Not on main by then → rc 4 (the executor's card names the PR) — the docs step after it fails loudly on a missing source.
//
// 세 얼굴: 관측 = origin/main 의 notes 원천 · 열린 release-docs/<v> PR / 판단 근거 = 원천 유무(멱등) / 수복과 인계 = PR 열기 → 착지
//          대기 → 시간 넘김 rc 4(카드 · PR 번호).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const notesSource = (version: string) => `release/public/docs/releases/${version}.md`;

interface PageEntry { id: string; slug: string; source: string; title: string; summary: string; read_when: string[]; position: number; since: string }

/** Write the notes page and register it newest-first (pure on a checkout · idempotent). Returns the changed paths. */
export function writeNotesPage(checkout: string, version: string, notesText: string): string[] {
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error(`notes-land: not a release version: ${version}`);
  if (!notesText.trim()) throw new Error('notes-land: the notes file is empty');
  const changed: string[] = [];
  const page = join(checkout, notesSource(version));
  const text = notesText.endsWith('\n') ? notesText : `${notesText}\n`;
  if (!existsSync(page) || readFileSync(page, 'utf8') !== text) { mkdirSync(join(page, '..'), { recursive: true }); writeFileSync(page, text); changed.push(notesSource(version)); }
  const pagesPath = join(checkout, 'website', 'pages.json');
  const registry = JSON.parse(readFileSync(pagesPath, 'utf8')) as { pages: PageEntry[] };
  const id = `releases/${version}`;
  if (!registry.pages.some(p => p.id === id)) {
    const first = registry.pages.findIndex(p => p.id.startsWith('releases/'));
    registry.pages.splice(first < 0 ? registry.pages.length : first, 0, {
      id, slug: `/releases/${version.replaceAll('.', '-')}`, source: notesSource(version), title: version,
      summary: `Changes in ${version}.`, read_when: [`You want to know what changed in ${version}`], position: 0, since: version,
    });
    writeFileSync(pagesPath, `${JSON.stringify(registry, null, 2)}\n`);
    changed.push('website/pages.json');
  }
  return changed;
}

/** The notes PR commit — with the trailers every seat commit carries (OP 12-10: Seat · Runtime · Co-Authored-By). The release
 *  graph runs as REL (ELANOUS_TRACK); the co-author is the release graph itself unless the env names the running brain. */
export function notesCommitMessage(version: string, env: NodeJS.ProcessEnv = process.env): string {
  const seat = env.ELANOUS_TRACK?.trim() || 'REL';
  const coAuthor = env.ELANOUS_RELEASE_COAUTHOR?.trim() || 'Elanous Release Graph <release-graph@elanous.invalid>';
  return `docs(release): ${version} public release notes (RELEASE-DOCS-ZERO-CHANGE)\n\nThe approved public notes the ${version} publish shipped, registered in website/pages.json so the docs deploy has a page to publish.\n\nSeat: ${seat}\nRuntime: release-graph(notes-land)\nCo-Authored-By: ${coAuthor}\n`;
}

type Run = (cmd: string, args: string[], cwd: string) => { status: number | null; stdout: string; stderr: string };
const sh: Run = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { maxBuffer: 16 * 1024 * 1024, cwd, encoding: 'utf8', timeout: 120_000 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };

export interface LandResult { state: 'on-main' | 'landed' | 'pr-open'; pr?: string; detail: string }

export function onMain(repo: string, version: string, run: Run = sh): boolean {
  run('git', ['fetch', '-q', 'origin', 'main'], repo);
  return run('git', ['cat-file', '-e', `origin/main:${notesSource(version)}`], repo).status === 0;
}

export async function landNotes(o: { repo: string; version: string; notesFile: string; waitMin: number; run?: Run; sleep?: (ms: number) => Promise<void> }): Promise<LandResult> {
  const run = o.run ?? sh; const sleep = o.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  if (onMain(o.repo, o.version, run)) return { state: 'on-main', detail: `${notesSource(o.version)} already on origin/main` };
  const branch = `release-docs/${o.version}`;
  const open = run('gh', ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number', '--jq', '.[0].number // empty'], o.repo);
  let pr = open.status === 0 ? open.stdout.trim() : '';
  if (!pr) {
    const wt = join(tmpdir(), `release-notes-${o.version}-${process.pid}`);
    const must = (args: string[], cwd: string) => { const r = run('git', args, cwd); if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim().slice(0, 300)}`); return r; };
    must(['worktree', 'add', '-q', '--detach', wt, 'origin/main'], o.repo);
    try {
      const changed = writeNotesPage(wt, o.version, readFileSync(o.notesFile, 'utf8'));
      must(['add', '--', ...changed], wt);
      must(['commit', '-q', '-m', notesCommitMessage(o.version)], wt);
      must(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], wt);
      const made = run('gh', ['pr', 'create', '--base', 'main', '--head', branch, '--title', `docs(release): ${o.version} public release notes`,
        '--body', `Release notes page for ${o.version} — the approved public notes the publish shipped (${o.notesFile.replace(/^.*\//u, '')}) ⊕ its website/pages.json entry. Opened by the release graph notes-land step.`], o.repo);
      if (made.status !== 0) throw new Error(`gh pr create failed: ${made.stderr.trim().slice(0, 300)}`);
      pr = made.stdout.trim().split('/').pop() ?? '';
    } finally { run('git', ['worktree', 'remove', '--force', wt], o.repo); rmSync(wt, { recursive: true, force: true }); }
  }
  const deadline = Date.now() + o.waitMin * 60_000;
  while (Date.now() < deadline) {
    await sleep(60_000);
    if (onMain(o.repo, o.version, run)) return { state: 'landed', pr, detail: `#${pr} landed — ${notesSource(o.version)} on origin/main` };
  }
  return { state: 'pr-open', pr, detail: `#${pr} open — ${notesSource(o.version)} not on origin/main after ${o.waitMin} min` };
}

if (import.meta.main) {
  const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const version = arg('version') ?? ''; const notesFile = arg('notes') ?? ''; const repo = arg('repo') ?? process.cwd();
  const waitMin = Number(arg('wait-min') ?? '0');
  landNotes({ repo, version, notesFile, waitMin }).then((r) => {
    process.stdout.write(`${JSON.stringify(r)}\n`);
    process.exit(r.state === 'pr-open' ? 4 : 0);
  }).catch((e) => { process.stderr.write(`notes-land: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
}
