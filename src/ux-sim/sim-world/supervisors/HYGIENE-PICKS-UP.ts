// HYGIENE-PICKS-UP · test universe, a synthetic home: the program each host runs, as its own process, on real git repositories, cut off on purpose.
// S: 12-24 09:20 the first name pass at headquarters was stopped after 90 s. It had written 452 of 1,019 fetch lines, one git each, and main's was not
//    among them: `git fetch origin main` no longer moved origin/main. Three more hosts were stopped the same way, and each would have begun again from nothing.
// Q: wherever a pass is cut off, is main's line there? Does the next try begin with the repository that was not done?
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { convergeGitHost, type GitHygienePolicy } from '../../../kit/git-ref-hygiene/host.js';
import { gitHygieneProgram, hqBusy, loadGitHygienePolicy, passEachHost, runHost } from '../../../kit/git-ref-hygiene/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OPEN = 1000, WRITES = 40, HOUR = 3_600_000; // not-policy: open pull requests, as many as our own repository has; more writes than one pass may make; an hour in ms
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HYGIENE-PICKS-UP', title: 'A name pass that is cut off leaves main in the fetch settings, and the next try begins where it stopped',
  async run(ctx) {
    const { HOME, PATH } = process.env;
    try {
      const shipped = loadGitHygienePolicy(), slug = 'sample/project', spec = { open_prs: true, forge_repo: slug, ref_budget: 300 };
      const policy = { ...shipped, repos: { repo_root: { ...spec, paths: ['hq/repo'] }, source_clone: { ...spec, paths: ['source/repo'] } } };
      const home = join(ctx.universeRoot, 'picks-up'), origin = join(home, 'origin.git'), bin = join(home, 'bin'), url = `https://${policy.fetch.forge_host}/${slug}.git`;
      const [hq, source] = [join(home, 'hq/repo'), join(home, 'source/repo')], mainLine = '+refs/heads/main:refs/remotes/origin/main';
      mkdirSync(bin, { recursive: true }); git(home, 'init', '-q', '--bare', '--initial-branch', 'main', origin);
      mkdirSync(dirname(hq), { recursive: true }); mkdirSync(dirname(source), { recursive: true });
      git(home, 'clone', '-q', origin, hq); git(hq, 'checkout', '-q', '-B', 'main'); git(hq, 'commit', '-q', '--allow-empty', '-m', 'Base');
      // names before «main» in the alphabet, as at headquarters
      const open = Array.from({ length: OPEN }, (_, i) => `a-${i}`), pulls = open.map((ref, i) => ({ number: i + 1, head: { ref, repo: { full_name: slug } } }));
      git(hq, 'push', '-q', 'origin', 'main');
      const base = git(hq, 'rev-parse', 'main'); // each open one has a commit of its own
      execFileSync('git', ['fast-import', '--quiet'], { cwd: origin, stdio: ['pipe', 'ignore', 'pipe'], input: open.map((ref, i) => `commit refs/heads/${ref}\ncommitter sim <sim@sim> ${1_700_000_000 + i} +0000\ndata 1\nx\nfrom ${base}\n\n`).join('') });
      git(home, 'clone', '-q', origin, source);
      for (const repo of [hq, source]) { git(repo, 'remote', 'set-url', 'origin', url); git(repo, 'config', `url.${origin}.insteadOf`, url); }
      git(hq, 'config', 'remote.no-address.tagOpt', '--no-tags'); // a remote without an address, as msb1 had: no pass there ever ended
      const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), count = join(home, 'writes');
      const fake = (body: string) => writeFileSync(join(bin, 'git'), `#!/bin/sh\n${body}\nexec "${real}" "$@"\n`, { mode: 0o755 });
      process.env.HOME = home; process.env.PATH = `${bin}${delimiter}${PATH}`;
      const pass = (p: GitHygienePolicy = policy, done: string[] = []) => runHost('local', true, gitHygieneProgram(p, Date.now(), { [slug]: pulls }, [], done), p);
      const fetchLines = (repo: string) => readFileSync(join(repo, '.git/config'), 'utf8').split('\n').flatMap(l => /^\s*fetch = (.*)$/u.exec(l)?.[1] ?? []);

      // C1 stopped after its 1st, 2nd, 3rd … write to the settings: main's line is there every time, and the settings can be read.
      git(hq, 'update-ref', 'refs/land-train/1', 'main'); // a name whose five days are counted
      const config = join(hq, '.git/config'), ages = join(hq, '.git/elanous-git-hygiene-ages.json'), kept = join(home, 'config.before'), only = { ...policy, repos: { repo_root: policy.repos.repo_root } };
      git(hq, 'config', '--replace-all', 'remote.origin.fetch', '+refs/heads/a-0:refs/remotes/origin/a-0'); git(hq, 'config', '--add', 'remote.origin.fetch', mainLine);
      copyFileSync(config, kept);
      // stopped at the names, the last and long step: the days of the old names count from this pass on.
      fake('[ "$1" = update-ref ] && kill -9 $PPID');
      assert.ok((await pass(only)).cut);
      assert.ok(existsSync(ages), 'stopped at the names: the clock of the old names has not started');
      const cuts: number[] = [];
      for (let at = 1; ; at++) {
        assert.ok(at <= WRITES, `a pass writes its settings more than ${WRITES} times`);
        copyFileSync(kept, config); rmSync(count, { force: true });
        fake(`if [ "$1" = config ] && { [ "$3" = --replace-all ] || [ "$3" = --add ]; }; then "${real}" "$@"; echo x >> "${count}"; [ "$(wc -l < "${count}")" -ge ${at} ] && kill -9 $PPID; exit 0; fi`);
        const { rows, cut } = await pass(only);
        if (!cut) { assert.deepEqual([rows.map(r => r.status), fetchLines(hq)], [['ok'], [mainLine]]); break; }
        assert.ok(fetchLines(hq).includes(mainLine), `stopped after write ${at}: main is not in ${JSON.stringify(fetchLines(hq))}`);
        cuts.push(at);
      }
      assert.ok(cuts.length >= 3, `only ${cuts.length} writes were cut`);

      // main's line is gone already, as at headquarters, and the forge does not answer: the line is back all the same.
      copyFileSync(kept, config); git(hq, 'config', '--replace-all', 'remote.origin.fetch', '+refs/heads/a-0:refs/remotes/origin/a-0');
      fake('[ "$1" = ls-remote ] && exec sleep 60');
      assert.ok((await pass({ ...only, transport: { ...policy.transport, host_timeout_ms: 3000 } })).cut);
      assert.deepEqual(fetchLines(hq), [mainLine]);

      // A host without a repository says that it is done; one that says nothing at all is not taken for it.
      assert.deepEqual(await pass({ ...policy, repos: { none: { ...policy.repos.repo_root!, paths: ['no/such/repo'] } } }), { rows: [] });
      assert.ok((await runHost('local', true, '', policy)).cut);

      // C2 the second repository takes too long: the first one's row is there, and the next try does only the second.
      fake(`case "$PWD" in */source/repo) [ "$1" = for-each-ref ] && exec sleep 60;; esac`);
      const now = Date.now(), slow = { ...policy, transport: { ...policy.transport, host_timeout_ms: 6000 } }, marks: boolean[] = [];
      const day = (hours: number, p: GitHygienePolicy) => passEachHost(['local'], home, new Date(now + hours * HOUR), policy.deletion.every_hours, (_, done) => pass(p, [...done]), (_, ok) => marks.push(ok)).then(r => r.flat());
      const said = (rows: Awaited<ReturnType<typeof day>>) => rows.flatMap(r => 'repo' in r && r.status === 'ok' ? [r.repo] : []);
      const cut = await day(0, slow);
      assert.deepEqual(said(cut), [hq]);
      assert.ok(cut.some(r => r.status === 'error'), 'the slow repository was not cut off');
      fake(':');
      const next = await day(1, policy);
      assert.deepEqual([said(next), next.length], [[source], 1]);
      assert.deepEqual([said(await day(2, policy)), marks], [[hq, source], [false, true, true]]); // done: from here every one again
      // C3 no time left: no other repository is begun, and it is said.
      assert.deepEqual(convergeGitHost(policy, now, home, { [slug]: pulls }, false, [], { until: 1 }).map(r => r.status), ['error', 'error']);
      // C4 a branch in OP/ beside the names in op/: on a disk that does not tell them apart the pass still ends, today and tomorrow, and moves the name on.
      const both = ['op/lower', 'OP/Upper', 'op/twin', 'OP/twin'], two = { [slug]: [...pulls, ...both.map((ref, i) => ({ number: OPEN + 1 + i, head: { ref, repo: { full_name: slug } } }))] };
      const tip = (ref: string) => git(source, 'rev-parse', `refs/remotes/origin/${ref}`);
      for (const [day, from] of ['main', 'a-2'].entries()) {
        const at = (ref: string) => git(origin, 'rev-parse', ref === 'OP/twin' && day ? 'a-3' : from); // two commits, and on such a disk one file
        for (const ref of both) { git(origin, 'update-ref', `refs/heads/${ref}`, at(ref)); git(origin, 'pack-refs', '--all'); } // packed one by one: both spellings stay at the forge
        assert.deepEqual(convergeGitHost({ ...policy, repos: { source_clone: policy.repos.source_clone } }, now + day * 24 * HOUR, home, two).map(r => [r.status, r.incident]), [['ok', undefined]]);
        const oneFile = existsSync(join(source, '.git/head'));
        for (const ref of both) assert.ok((oneFile && ref.endsWith('twin') ? both.filter(b => b.endsWith('twin')) : [ref]).map(at).includes(tip(ref)), `${ref} is at ${tip(ref)}`);
      }
      // C5 the HQ above its load does no pass of its own.
      assert.deepEqual([hqBusy(policy.transport.hq_max_load + 0.1, policy), hqBusy(policy.transport.hq_max_load, policy)], [true, false]);
      ctx.recorder.event('hygiene.cut', { writes: cuts.length, first: said(cut).length, next: next.length });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { process.env.HOME = HOME; process.env.PATH = PATH; }
  },
}];
