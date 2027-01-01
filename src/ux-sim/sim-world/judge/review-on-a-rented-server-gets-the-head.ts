// REVIEW-ON-A-RENTED-SERVER-GETS-THE-HEAD (12-31 13:22 KST: #64580 and #64577 ended every time with «gh auth login» on a rented server). Real git stores,
// the real placement and the real review body; only GitHub, ssh and the model are made up. No server here has a GitHub login.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewBrainRequest } from '../../../agent-substrate/review-brain-placement.js';
import { dispatchReview } from '../../../agent-substrate/review-body.js';
import { livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview } from '../../../agent-substrate/review-placement.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
import type { SimWorldScenario } from '../types.js';

const SUBSTRATE = join(import.meta.dir, '../../../agent-substrate');
const HTTPS = 'https://github.com/acme/widgets.git';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ON-A-RENTED-SERVER-GETS-THE-HEAD',
  title: 'A review on a server without a GitHub login gets the head from headquarters and gives a result',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rented'), at = (...p: string[]) => join(root, ...p);
    const keys = ['PATH', 'ELN_GH_REAL', 'GIT_CONFIG_GLOBAL', 'GIT_SSH_VARIANT', 'GIT_CONFIG_NOSYSTEM', 'SIM_PR_VIEWS'] as const, before = keys.map(k => process.env[k]), unpin = pinFixedReviewColumn();
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...a],
      { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();
    const script = (name: string, text: string) => { writeFileSync(at(name), `#!/bin/sh\n${text}\n`); chmodSync(at(name), 0o755); return at(name); };
    const maps = (file: string, store: string) => writeFileSync(file, `[url "${store}"]\n\tinsteadOf = ${HTTPS}\n`);
    try {
      mkdirSync(at('work'), { recursive: true }); mkdirSync(at('views'));
      const work = at('work');
      git(work, 'init', '-q', '-b', 'main');
      const commit = (name: string, text: string) => { writeFileSync(join(work, name), text); git(work, 'add', '-A'); git(work, 'commit', '-qm', name); return git(work, 'rev-parse', 'HEAD'); };
      const first = commit('old.ts', 'export const old = 1;\n');
      const left = commit('main-only.ts', 'export const mainOnly = 1;\n');
      const branch = (name: string, file: string) => { git(work, 'checkout', '-q', '-b', name, left); const head = commit(file, `export const made = '${file}';\n`); git(work, 'checkout', '-q', 'main'); return head; };
      const open = branch('open-pr', 'open.ts'), merged = branch('merged-pr', 'merged.ts'), looped = branch('loop-pr', 'loop.ts');
      const landed = commit('merged.ts', "export const made = 'merged.ts';\n");
      git(root, 'clone', '-q', '--bare', work, 'github.git');
      git(root, 'clone', '-q', at('github.git'), 'hq'); git(at('hq'), 'remote', 'set-url', 'origin', HTTPS);
      maps(at('hq.gitconfig'), at('github.git'));

      // The servers: their own store has only the first commit of main. The mirror beside it is all they can read.
      const server = (host: string, mirrorAt: string) => {
        mkdirSync(at(host, 'elanous-hq'), { recursive: true });
        for (const [name, tip] of [['mirror.git', mirrorAt], ['elanous-hq/repo.git', first]] as const) {
          git(root, 'init', '-q', '--bare', '-b', 'main', at(host, name)); git(work, 'push', '-q', at(host, name), `${tip}:refs/heads/main`);
        }
        const repo = at(host, 'elanous-hq/repo.git');
        git(repo, 'remote', 'add', 'origin', HTTPS); git(repo, 'update-ref', 'refs/remotes/origin/main', first);
        maps(at(host, '.gitconfig'), at(host, 'mirror.git'));
        writeFileSync(at(host, 'eln'), `#!/bin/sh\nexport ELANOUS_STATE_DIR="$HOME/.elanous" ELANOUS_STATE_DIR_SOURCE=explicit\nexec "${process.execPath}" "${at('body.ts')}" "$@"\n`); chmodSync(at(host, 'eln'), 0o755);
        return repo;
      };
      const rented = server('rented', landed), behind = server('behind', first), own = server('own', landed);
      const noLogin = script('gh', "echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4");
      const door = script('door', `h=$1; shift; export HOME="${root}/$h" GIT_CONFIG_GLOBAL="${root}/$h/.gitconfig" PATH="${root}:$PATH"; cd "$HOME" || exit 255; exec sh -c "$*"`);
      writeFileSync(at('body.ts'), `
        import { spawnSync } from 'node:child_process';
        import { writeFileSync } from 'node:fs';
        import { harness, OPTS } from '${SUBSTRATE}/self-review-cli-repo-fixture.ts';
        import { runSelfReviewCliCommand } from '${SUBSTRATE}/self-review-cli.ts';
        const run = (bin, args, timeout, env) => { const r = spawnSync(bin, args, { encoding: 'utf8', timeout, env: { ...process.env, ...env } }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
        const h = harness(), pr = process.argv.find(a => /^[0-9]+$/.test(a));
        const deps = { ...h.deps, prViewOnce: true, gh: (a, t) => run('${noLogin}', a, t), git: (a, t, e) => run('git', a, t, e), reviewRepositoryPath: process.cwd(),
          reviewPullRequest: async (input, llm) => { writeFileSync(process.env.HOME + '/read-' + pr + '.diff', input.prDiff); return h.deps.reviewPullRequest(input, llm); } };
        const out = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, save: 'pr', noContextPack: true }, deps);
        console.log(JSON.stringify(out.results));
        process.exit(out.failed ? 1 : 0);
      `);

      const view = (pr: number, head: string, state: string, name: string) => {
        const repo = { name: 'widgets', full_name: 'acme/widgets', owner: { login: 'acme' } };
        writeFileSync(at('views', `${pr}.rest`), JSON.stringify({ number: pr, title: `PR ${pr}`, body: 'A change.', state: state === 'OPEN' ? 'open' : 'closed', merged: state === 'MERGED', merge_commit_sha: state === 'MERGED' ? landed : null,
          html_url: `https://github.com/acme/widgets/pull/${pr}`, head: { sha: head, ref: name, repo }, base: { sha: left, ref: 'main', repo } }));
        writeFileSync(at('views', `${pr}.json`), JSON.stringify({ number: pr, title: `PR ${pr}`, body: 'A change.', state, headRefOid: head,
        baseRefOid: left, headRefName: name, baseRefName: 'main', isCrossRepository: false, headRepository: { name: 'widgets' }, headRepositoryOwner: { login: 'acme' },
        url: `https://github.com/acme/widgets/pull/${pr}`, mergeCommit: state === 'MERGED' ? { oid: landed } : null }));
      };
      view(5502, open, 'OPEN', 'open-pr'); view(5503, merged, 'MERGED', 'merged-pr'); view(5504, looped, 'OPEN', 'loop-pr');
      // Headquarters may ask GitHub in either of its two ways.
      mkdirSync(at('hqbin'));
      process.env.ELN_GH_REAL = script('hqbin/gh', 'for a in "$@"; do case $a in */pulls/[0-9]*) exec cat "$SIM_PR_VIEWS/${a##*/}.rest";; [0-9]*) exec cat "$SIM_PR_VIEWS/$a.json";; esac; done; exit 1');
      process.env.PATH = `${at('hqbin')}:${process.env.PATH}`;
      process.env.SIM_PR_VIEWS = at('views'); process.env.GIT_CONFIG_GLOBAL = at('hq.gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1'; process.env.GIT_SSH_VARIANT = 'simple';

      const review = async (pr: number, hosts: readonly string[], o: { permanent?: true; loop?: true; during?: () => void } = {}) => {
        const { brain } = reviewBrainRequest(pr, { model: 'terra' }, { NODE_ENV: 'test' });
        assert.ok(brain);
        const live = livePlacementDeps(at('state'), { headRoad: { cwd: at('hq'), gitSsh: door } });
        const events: { event: string; host?: string; why?: string }[] = [], failures: string[] = [], ran: string[] = [];
        let said: Buffer | undefined, why = '';
        const policy = { ...loadReviewPlacementPolicy(), localSlots: {}, remoteEntry: '$HOME/eln', remoteConfigDir: '$HOME/.elanous' };
        const ports = { ...live, out: (b: Buffer) => { said = b; }, hosts: () => ({ localCap: 0, hosts: hosts.map((host, load1) => ({ host, load1, cap: 2, ncpu: 16, preemptible: !o.permanent })) }), place: ({ candidates }: { candidates: readonly { host: string }[] }) => hosts.filter(h => candidates.some(c => c.host === h)),
          relayFor: () => () => ({ backend: 'codex', url: 'http://127.0.0.1:1' }), brainChoices: () => (host: string) => ({ ok: true, role: 'review' as const, host, id: 'sim', provider: 'codex', model: 'sim', billing: 'subscription' as never, account: 'sim', why: 'sim', skipped: [], failoverLeft: 0 }),
          recordSelection: () => true, reviewerBlocked: () => null, sticky: undefined, isHq: () => true, trackBody: () => () => {}, interrupted: () => false, reportBrain: () => {}, overCapAllow: () => null, takeFiles: () => {}, localFiles: () => null,
          recordRetryFailure: (_pr: number, _head: string, _reviewer: string, reason: string) => { failures.push(reason); }, sleep: async () => false, fail: (text: string) => { why = text; },
          log: (event: string, data: Record<string, unknown>) => { events.push({ event, host: data.host as string, why: data.why as string }); },
          ssh: (host: string, command: string, opts: { input?: Buffer }) => {
            const body = command.includes(' self review ') && !command.startsWith('rm ');
            if (body) ran.push(host);
            const r = spawnSync(door, [host, command], { input: opts.input, maxBuffer: 16 << 20 });
            if (body) { ctx.recorder.event('rented.body', { host, rc: r.status, out: String(r.stdout).slice(-600), err: String(r.stderr).slice(-600) }); o.during?.(); }
            return { rc: r.status, stdout: r.stdout };
          } } satisfies Parameters<typeof dispatchReview>[3];
        // The review loop and a hand each have their own way to the same server.
        const rc = o.loop ? await dispatchReview(['self', 'review', String(pr), '--json', '--full'], { NODE_ENV: 'test' }, at('state'), ports, async () => 1, policy, { pollIntervalSeconds: 0.05, termGraceSeconds: 0.05, readyIntervalSeconds: 0.01, cleanupMarginSeconds: 0.05 })
          : await placeSelfReview({ localHost: 'hq', reviewArgv: [String(pr), '--json'], prArgs: [String(pr)], env: { NODE_ENV: 'test' }, brain, remoteArgv: () => [String(pr), '--json'], policy, takeStdout: b => { said = b; } }, ports);
        const row = said ? [JSON.parse(said.toString().trim().split('\n').at(-1)!)].flat()[0] : undefined;
        ctx.recorder.event('rented.review', { pr, hosts, rc, ran, row, why, events, failures });
        return { rc, ran, row, why, events, failures };
      };
      const read = (host: string, pr: number) => existsSync(at(host, `read-${pr}.diff`)) ? readFileSync(at(host, `read-${pr}.diff`), 'utf8') : '';
      const filesOf = (diff: string) => [...diff.matchAll(/^diff --git a\/(\S+)/gmu)].map(m => m[1]);

      // A landed PR, as measured. The first server's copy of main ends before the PR began: it is refused by name, and the next one gives the result.
      const after = await review(5503, ['behind', 'rented']);
      assert.equal(after.row?.reviewed, true, `a landed PR has a result: ${JSON.stringify(after.row ?? after.why)}`);
      assert.equal(after.row.headCommit, merged);
      assert.deepEqual([after.rc, after.ran, filesOf(read('rented', 5503)), after.failures], [0, ['rented'], ['merged.ts'], []], 'the next server read exactly the change of the PR, and nobody blames the reviewer');
      assert.match(after.events.find(e => e.event === 'host-refused' && e.host === 'behind')?.why ?? '', /^this host could not take the head: /u);
      assert.throws(() => git(behind, 'cat-file', '-e', `${merged}^{commit}`));

      // An open PR: its branch is confirmed by headquarters. No server got a login on the way.
      const now = await review(5502, ['rented']);
      assert.deepEqual([now.rc, now.row?.reviewed, now.row?.headCommit, filesOf(read('rented', 5502))], [0, true, open, ['open.ts']]);
      assert.equal(git(rented, 'rev-parse', `refs/heads/capsule-base/${open}`), open);
      for (const file of ['.config/gh/hosts.yml', '.git-credentials', '.netrc']) assert.equal(existsSync(at('rented', file)), false, `${file} is not on the server`);
      assert.doesNotMatch(readFileSync(at('rented', '.gitconfig'), 'utf8'), /credential|token/iu);

      // The branch moves while the server reads the old head: no verdict.
      git(work, 'checkout', '-q', 'open-pr'); const newer = commit('open.ts', 'export const made = 2;\n');
      const moved = await review(5502, ['rented'], { during: () => git(work, 'push', '-q', at('github.git'), `${newer}:refs/heads/open-pr`) });
      assert.deepEqual([moved.row?.reviewed, moved.row?.stale, moved.failures], [false, true, []], 'a branch that moved gets no verdict');
      // Then GitHub's copy of the PR is still the old one: headquarters says so and no server is blamed.
      const unsure = await review(5502, ['rented']);
      assert.deepEqual([unsure.ran, unsure.events.some(e => e.event === 'host-refused')], [[], false]);
      assert.match(unsure.why, /does not stand at/u);

      // The next round of the same PR: the server compares with the head it reviewed before, without GitHub.
      view(5502, newer, 'OPEN', 'open-pr');
      const second = await review(5502, ['rented']);
      assert.deepEqual([second.rc, second.row?.reviewed, second.row?.headCommit, second.row?.evidence, second.row?.basedOn], [0, true, newer, 'saved-review-delta', open]);
      assert.match(read('rented', 5502), /export const made = 2;/u);

      // The review loop's way: the saved review comes back to headquarters.
      const loop = await review(5504, ['rented'], { loop: true });
      assert.deepEqual([loop.rc, loop.row?.reviewed, loop.row?.headCommit, filesOf(read('rented', 5504))], [0, true, looped, ['loop.ts']]);
      assert.ok(existsSync(at('state', 'review-results', `pr-5504-${looped.slice(0, 12)}.json`)), 'the saved review is at headquarters');

      // A permanent server goes on as today: nothing is sent to it.
      await review(5502, ['own'], { permanent: true });
      assert.throws(() => git(own, 'cat-file', '-e', `${newer}^{commit}`));
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'a review on a rented server', diff: String(error).replaceAll('\n', ' ').slice(0, 900) }; }
    finally { unpin(); keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; }); rmSync(root, { recursive: true, force: true }); }
  },
}];
