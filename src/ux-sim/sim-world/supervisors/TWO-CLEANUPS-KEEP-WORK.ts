// TWO-CLEANUPS-KEEP-WORK · test universe, a synthetic home: the folder clean-up and the daily clean-up of names run on the same repository, as they are.
// S: 12-24 a pass removed 111 finished fleet folders. A linked folder leaves its branch in the server's shared repository, so its commit stays there.
// Q: the daily pass deletes branches. After both ran for days, is there a commit that neither the forge nor this repository holds?
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DAY = 86_400_000; // not-policy: a unit
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWO-CLEANUPS-KEEP-WORK', title: 'After the clean-up of folders and the clean-up of names, every commit of a removed folder is still held by the forge or by a name',
  async run(ctx) {
    try {
      const shipped = loadGitHygienePolicy();
      // Once in a plain clone, once in a repository without a checkout that also follows the open pull requests, like the HQ's shared one.
      for (const shared of [false, true]) {
        const policy = { ...shipped, repos: { repo_root: { ...shipped.repos.repo_root!, open_prs: shared, forge_repo: 'sample/project' } }, deletion: { ...shipped.deletion, first_run: 100 } };
        const home = join(ctx.universeRoot, shared ? 'shared' : 'checkout'), forge = join(home, 'forge.git'), repo = join(home, policy.repos.repo_root.paths[0]!);
        const hands = join(home, 'hands'), fleet = join(home, 'fleet-work'), state = join(home, '.elanous'), missions = join(state, 'agent-missions');
        for (const dir of [join(repo, '..'), hands, fleet, missions]) mkdirSync(dir, { recursive: true });
        git(home, 'init', '-q', '--bare', '--initial-branch', 'main', forge); git(forge, 'update-ref', 'refs/heads/main', git(forge, 'commit-tree', '-m', 'base', execFileSync('git', ['mktree'], { cwd: forge, input: '', encoding: 'utf8' }).trim()));
        git(home, 'clone', '-q', ...(shared ? ['--bare'] : []), forge, repo);
        if (shared) git(repo, 'config', 'core.bare', 'false'); // as the HQ's own: no checkout, and it says it is not bare
        assert.equal(git(repo, 'rev-parse', '--is-inside-work-tree'), String(!shared));
        const push = (oid: string, ref: string) => git(repo, 'push', '-q', 'origin', `${oid}:${ref}`);

        // Each case is one commit in a hand folder and one in a folder of finished fleet work, with what holds that commit before the first pass.
        const now = Date.now(), folders: Record<string, { dir: string; oid: string }> = {};
        const folder = (name: string, detached: boolean, hold: (oid: string, name: string) => void) => {
          for (const [kind, dir] of [['hand', join(hands, 'HAND-1/work', name)], ['fleet', join(fleet, 'wave', name)]] as const) {
            git(repo, 'worktree', 'add', '-q', ...(detached ? ['--detach'] : ['-b', `${kind}/${name}`]), dir, 'main');
            writeFileSync(join(dir, 'work.txt'), `${kind} ${name}\n`); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', `${kind} ${name}`);
            const oid = git(dir, 'rev-parse', 'HEAD'); hold(oid, `${kind}-${name}`); folders[`${kind} ${name}`] = { dir, oid };
            writeFileSync(join(missions, `${kind}-${name}.json`), JSON.stringify({ cwd: dir, status: 'completed', updatedAt: new Date(now + DAY).toISOString() }));
          }
        };
        folder('branch-only-here', false, () => {});
        folder('nothing-holds-it', true, () => {});
        folder('scratch-name-only', true, (oid, n) => { git(repo, 'update-ref', `refs/land-train/${n}`, oid); });
        folder('gate-name-only', true, (oid, n) => { git(repo, 'update-ref', `${policy.gate_refs.prefix}${n}`, oid); });
        folder('forge-branch', false, (oid, n) => { push(oid, `refs/heads/${n}`); });
        folder('forge-branch-detached', true, (oid, n) => { push(oid, `refs/heads/${n}`); });
        folder('under-forge-branch', false, (oid, n) => { push(git(repo, 'commit-tree', '-m', 'one more', '-p', oid, `${oid}^{tree}`), `refs/heads/${n}`); });
        folder('pull-request', false, (oid, n) => { push(oid, `refs/pull/${n === 'hand-pull-request' ? 7 : 8}/head`); });
        let pull = 9;
        folder('ended-with-scratch-names', true, (oid, n) => { push(oid, `refs/pull/${pull++}/head`); git(repo, 'update-ref', `refs/land-train/${n}`, oid); git(repo, 'update-ref', `${policy.gate_refs.prefix}${n}`, oid); });
        git(repo, 'fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*');
        // Sent by address: a branch of the forge that has no name here, as after a push from a repository that follows main only.
        folder('forge-branch-unseen', true, (oid, n) => { git(repo, 'push', '-q', forge, `${oid}:refs/heads/${n}`); });
        const url = `https://${policy.fetch.forge_host}/${policy.repos.repo_root.forge_repo}.git`;
        git(repo, 'remote', 'set-url', 'origin', url); git(repo, 'config', `url.${forge}.insteadOf`, url);

        const open = shared ? [{ number: 99, head: { ref: 'hand-forge-branch', sha: folders['hand forge-branch']!.oid, repo: { full_name: 'sample/project' } } }] : [];
        const at = (days: number) => new Date(now + days * DAY);
        const names = (day: number) => { const [row] = convergeGitHost(policy, at(day).getTime(), home, { 'sample/project': open }); assert.equal(row?.status, 'ok', row?.incident); return row!.deleted!; };
        const pass = (day: number) => runHandWtAge({ root: hands, apply: true, policy: loadHandWtAgePolicy(), homeDir: home, stateRoot: state }, { ...liveHandWtAgeDeps, now: () => at(day), freeMb: () => 500_000, busyPaths: () => [] });
        /** Commits in the forge's main and pull requests, or under a name here. A plain branch of the forge does not count: the forge's own clean-up may take it. */
        const held = (oid: string) => [[forge, 'refs/heads/main', 'refs/pull/'], [repo, 'refs/']].some(([where, ...refs]) => {
          try { return git(where!, 'for-each-ref', '--contains', oid, '--format=%(refname)', ...refs) !== ''; } catch { return false; }
        });
        names(0);
        const deleted: string[] = [];
        for (let day = 5; day < 5 + 4 * shipped.deletion.min_age_days; day += shipped.deletion.min_age_days) {
          pass(day);
          deleted.push(...names(day));
        }
        const removed = Object.entries(folders).filter(([, f]) => !existsSync(f.dir)).map(([n]) => n).sort(), lost = Object.entries(folders).filter(([n, f]) => removed.includes(n) && !held(f.oid)).map(([n]) => n).sort();
        ctx.recorder.event('two-cleanups.end', { shared, removed, deleted, lost });
        // Two commits are held by a plain branch of the forge alone. Its own clean-up takes such a branch only at the commit of an ended pull request,
        // or when main has the work (FORGE-BRANCHES-GO-DAILY, FORGE-BRANCHES-PROVEN). Nothing else may be here: `kept-unpushed` and `forgeKeeps` in host.ts see to it.
        const plain = ['fleet forge-branch-unseen', 'hand forge-branch-unseen'];
        assert.deepEqual(lost, plain, `held by a plain branch or by nothing: ${lost.join(', ')}`);
        for (const n of plain) assert.equal(git(forge, 'rev-parse', `refs/heads/${n.replace(' ', '-')}`), folders[n]!.oid);
        // Both did their work: folders went, a branch the forge keeps for good went, and what only a name here holds kept that name.
        assert.deepEqual(removed, ['fleet ended-with-scratch-names', 'fleet forge-branch', 'fleet forge-branch-detached', 'fleet forge-branch-unseen', 'fleet pull-request', 'fleet under-forge-branch',
          'hand branch-only-here', 'hand ended-with-scratch-names', 'hand forge-branch', 'hand forge-branch-detached', 'hand forge-branch-unseen', 'hand pull-request', 'hand under-forge-branch']);
        assert.deepEqual(deleted.sort(), [...['fleet', 'hand'].flatMap(k => [`${policy.gate_refs.prefix}${k}-ended-with-scratch-names`, `refs/heads/${k}/pull-request`, `refs/land-train/${k}-ended-with-scratch-names`])].sort());
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
