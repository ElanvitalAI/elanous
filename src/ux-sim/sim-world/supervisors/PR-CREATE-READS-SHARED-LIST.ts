// PR-CREATE-READS-SHARED-LIST (12-23 05:26): opening one draft PR read the files of 891 open PRs from GitHub one by one, hit the rate
// limit, waited 90 seconds, tried twice more and opened the PR unmeasured, 12 minutes later. The create guard asked whether its runner
// was the production one, and the manager hands it a wrapped runner. The real manager over a real git remote; only `gh` is a stand-in.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { governorHome } from '../../../kit/gh-governor/index.js';
import type { SimWorldScenario } from '../types.js';

const MANAGER = resolve(import.meta.dir, '../../../autopilot/pr-manager.ts');
const SLUG = 'acme/widget';

/** One PR through the production manager. `listed` = the open PRs of the shared list, null = no list and GitHub refuses to give one.
 *  PR 301 is a real branch that changed the same line of base.ts as this one. */
function open(root: string, listed: { number: number; title: string; body?: string; files: string[] }[] | null, o: { draft?: boolean; refuse?: boolean; skipped?: boolean } = {}) {
  const bin = join(root, 'bin'), state = join(root, 'state'), work = join(root, 'work'), bare = join(root, 'github.git'), log = join(root, 'gh.log');
  for (const dir of [bin, governorHome(state), join(root, 'home')]) mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file: string, text = file) => { writeFileSync(join(work, file), text); git(work, 'add', file); git(work, 'commit', '-qm', file); return git(work, 'rev-parse', 'HEAD'); };
  git(root, 'init', '-q', '--bare', bare); git(root, 'init', '-q', '-b', 'main', work);
  git(work, 'remote', 'add', 'origin', `https://github.com/${SLUG}.git`); git(work, 'config', `url.${bare}.insteadOf`, `https://github.com/${SLUG}.git`);
  git(work, 'config', 'user.name', 't'); git(work, 'config', 'user.email', 't@t');
  const base = commit('base.ts'); git(work, 'push', '-q', 'origin', 'main'); git(work, 'fetch', '-q', 'origin');
  git(work, 'checkout', '-qb', 'pr-301'); const rival = commit('base.ts', 'theirs'); git(work, 'push', '-q', 'origin', 'pr-301');
  git(work, 'checkout', '-qb', 'cell-part', 'main'); commit('mine.ts'); commit('base.ts', 'ours');
  writeFileSync(join(state, 'config.json'), JSON.stringify(o.refuse ? { prTool: { hunkOverlap: 'refuse' } } : {}));
  if (listed) writeFileSync(join(governorHome(state), 'open-prs-acme_widget.json'), JSON.stringify({ v: 1, slug: SLUG, fetchedAt: Date.now(), ...(o.skipped ? { skipped: [{ number: 302, head: base, why: 'files-unreadable' }] } : {}), prs: listed.map(p => ({
    number: p.number, headRefOid: p.number === 301 ? rival : base, headRefName: `pr-${p.number}`, baseRefName: 'main', isDraft: true, state: 'OPEN', title: p.title, body: p.body ?? '', updatedAt: '2026-12-22T20:00:00Z', labels: [], files: p.files.map(path => ({ path })) })) }));
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
echo "$*" >> '${log}'
case "$1 $2" in
  "pr create") echo 'https://github.com/${SLUG}/pull/77' ;;
  "pr list") case "$*" in *--head*) ;; *) echo 'API rate limit exceeded' >&2; exit 1 ;; esac ;;
  api*) echo 'API rate limit exceeded' >&2; exit 1 ;;
esac
`);
  chmodSync(join(bin, 'gh'), 0o755);
  const script = `import { makePrManager } from ${JSON.stringify(MANAGER)};
Atomics.wait = () => 'timed-out';
console.log('OUT ' + JSON.stringify(makePrManager().upsertPr({ branch: 'cell-part', worktreePath: ${JSON.stringify(work)}, title: 'The part', body: '칸: CELL-A', commitMessage: 'part', base: 'origin/main', draft: ${o.draft ?? true}, waitForPushRetry() {} })));`;
  writeFileSync(join(root, 'open.ts'), script);
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: join(root, 'home'), TMPDIR: process.env.TMPDIR, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const r = spawnSync(process.execPath, [join(root, 'open.ts')], { cwd: work, encoding: 'utf8', env, timeout: 60_000 });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { result: /^OUT (.*)$/mu.exec(r.stdout)?.[1] ?? `${r.stdout.slice(-300)}${r.stderr.slice(-600)}`, calls, pages: calls.filter(c => /pulls\?state=open|\/files\?/u.test(c)).length, create: calls.find(c => c.startsWith('pr create')) ?? '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-CREATE-READS-SHARED-LIST',
  title: 'Opening a PR checks the shared open-PR list and asks GitHub for no file pages; the same cell and the same changed line are still found there; without a list the PR opens as unmeasured',
  async run(ctx) {
    const at = (name: string) => { const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true }); return dir; };
    const many = Array.from({ length: 200 }, (_, i) => ({ number: i + 1, title: `Other ${i}`, files: [`other-${i}.ts`] }));
    const cell = { number: 300, title: 'The part', body: '칸: CELL-A', files: ['mine.ts'] }, rival = { number: 301, title: 'Same line', files: ['base.ts'] };
    type Seen = ReturnType<typeof open>;
    const cases: [string, Seen, (s: Seen) => boolean][] = [
      ['listed', open(at('listed'), many), s => s.create !== '' && !s.create.includes('--label') && s.pages === 0 && s.result.includes('pull/77')],
      ['same-cell', open(at('same-cell'), [...many, cell]), s => s.create === '' && s.pages === 0 && s.result.includes('"reason":"guard"') && s.result.includes('CELL-A') && s.result.includes('#300')],
      // Same line, default: the PR opens and carries the warning. With `prTool.hunkOverlap: refuse` it does not open.
      ['same-line', open(at('same-line'), [...many, rival]), s => s.create.endsWith('--label pr-guard:hunk-overlap') && s.pages === 0],
      ['same-line-refuse', open(at('same-line-refuse'), [...many, rival], { refuse: true }), s => s.create === '' && s.pages === 0 && s.result.includes('"reason":"guard"') && s.result.includes('#301')],
      // A PR the list could not read may be the same cell: the new one opens unmeasured, not as «nobody else».
      ['skipped', open(at('skipped'), many, { draft: false, skipped: true }), s => s.create.includes(' --draft ') && s.create.endsWith('--label pr-guard:unmeasured') && s.pages === 0],
      // Not asked as a draft: an unmeasured PR becomes one, with the label that keeps it from landing.
      ['no-list', open(at('no-list'), null, { draft: false }), s => s.create.includes(' --draft ') && s.create.endsWith('--label pr-guard:unmeasured') && !s.calls.some(c => /\/pulls\/\d+\/files/u.test(c))],
    ];
    for (const [name, seen, ok] of cases) {
      ctx.recorder.event('pr-create', { name, created: seen.create !== '', pages: seen.pages });
      if (!ok(seen)) return { ok: false, reason: name, diff: JSON.stringify({ ...seen, calls: seen.calls.slice(0, 12) }) };
    }
    return { ok: true };
  },
}];
