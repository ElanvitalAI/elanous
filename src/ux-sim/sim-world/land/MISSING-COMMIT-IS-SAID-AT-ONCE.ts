// MISSING-COMMIT-IS-SAID-AT-ONCE — S: before a merge the train reads main's newest commit once more and asks git whether it is here.
// C: 12-29 06:14: headquarters' store is a partial clone, so git answered «is it here?» for a commit the other landing line had just made by downloading
// what belongs to it: a minute each, twice for one merge, while the lock was held and the whole train stood. Q: how is a missing commit seen at once?
// A: git is asked without the download, the commit is then fetched once by its name, and a main that cannot be read lands nothing.
// Real: the queue, the train, the re-read under the merge lock, git, a partial clone and its remote. Replaced: the check and the land command.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const DOC = 50504;

async function landing(root: string, broken: boolean) {
  const w = await world(root), repo = w.paths.repo, origin = join(w.dir, 'hub', basename(w.dir), 'repo.git'), other = join(w.dir, 'other'), trace = join(w.dir, 'trace');
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(dirname(origin), { recursive: true }); // the last two names of the remote are those the world wrote its list of heads under
  git(w.dir, 'clone', '-q', '--mirror', repo, origin);
  for (const key of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) git(origin, 'config', key, 'true');
  git(repo, 'remote', 'set-url', 'origin', `file://${origin}`); git(repo, 'config', 'remote.origin.promisor', 'true'); git(repo, 'config', 'remote.origin.partialclonefilter', 'blob:none');
  git(w.dir, 'clone', '-q', '-b', 'main', origin, other);
  let tip = '';
  const moves = () => { // the other line lands
    mkdirSync(join(other, dirname('docs/other/line.md')), { recursive: true }); writeFileSync(join(other, 'docs/other/line.md'), 'the other line landed\n');
    git(other, 'add', '.'); git(other, 'commit', '-qm', 'the other line'); git(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main'); tip = git(other, 'rev-parse', 'HEAD');
    if (broken) { const tree = git(other, 'rev-parse', 'HEAD^{tree}'); rmSync(join(origin, 'objects', tree.slice(0, 2), tree.slice(2)), { force: true }); }
  };
  const before = process.env.GIT_TRACE2_EVENT; process.env.GIT_TRACE2_EVENT = trace;
  try {
    const r = await serve(w, [DOC], { lane: 'fast', atLock: () => { if (!tip) moves(); } });
    const lines = (existsSync(trace) ? readFileSync(trace, 'utf8') : '').split('\n');
    return { merged: r.merged, moved: !!tip, // git's own trace: the child it starts to get a missing object, and the fetches somebody asked for by name
      downloadsOfAQuestion: lines.filter(l => l.includes('"event":"child_start"') && l.includes('negotiationAlgorithm=noop')).length,
      fetchedOnPurpose: lines.filter(l => l.includes('"event":"start"') && l.includes('"fetch"') && !l.includes('negotiationAlgorithm=noop') && !!tip && l.includes(tip)).length,
      fromMainOnly: lines.some(l => l.includes('"event":"start"') && !!tip && l.includes(tip) && l.includes('--negotiation-tip=refs/remotes/origin/main')),
      last: r.events.filter(e => e.event !== 'train.leverage-refused').map(e => `${e.event} ${String(e.why ?? e.error ?? e.detail ?? JSON.stringify(e.skipped ?? ''))}`.slice(0, 160)).slice(0, 9) };
  } finally { if (before === undefined) delete process.env.GIT_TRACE2_EVENT; else process.env.GIT_TRACE2_EVENT = before; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSING-COMMIT-IS-SAID-AT-ONCE', title: 'A main commit that is not here is fetched once by its name before a merge, never by the question itself',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'missing-'));
    try {
      const good = await landing(root, false);
      if (!good.moved) return simWorldFailure('C0: main never moved under the lock, so nothing was tried', JSON.stringify(good).slice(0, 900));
      if (good.downloadsOfAQuestion) return simWorldFailure('C1: the question whether a commit is here downloaded it', JSON.stringify(good).slice(0, 900));
      if (good.fetchedOnPurpose !== 1 || !good.fromMainOnly || good.merged !== `${DOC}`) return simWorldFailure('C2: the new main was not fetched once and landed on', JSON.stringify(good).slice(0, 900));
      const bad = await landing(root, true);
      if (!bad.moved || bad.merged) return simWorldFailure('E1: a PR landed on a main that could not be read', JSON.stringify(bad).slice(0, 900));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
