// SPOT-CHECK-ITEMS — a worker's copy of main is measured in minutes and merges, brought up to date by the sweep, and the folders of a new worker are
// checked whole. Real git folders, the real probe lines and the real sweep; ssh is this machine's bash with another home. No network, no cloud.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { parseReadinessPolicy, probeScript, readinessPolicyPath, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { liveMainLine, refreshMainCopy } from '../../../kit/host-readiness/main-copy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOOD = ['tailnet=ok', 'bun=1', 'git=git', 'node=v26.0', 'native=ok', 'pty_spawn=ok', 'disk_free_kb=99999999', 'root_free_kb=314572800', 'mem_total_kb=99999999'];
const URL = 'https://example.invalid/repo.git';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-CHECK-ITEMS', title: 'A copy of main that fell behind is brought up to date or gets no work, and a new worker says which folder is not whole',
  async run(ctx) {
    try {
      const now = Math.floor(Date.now() / 1000), policy = parseReadinessPolicy(readFileSync(readinessPolicyPath(), 'utf8')).policy!, copy = policy.mainCopy!;
      const git = (dir: string, args: string[], at = now) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_DATE: `${at} +0000`, GIT_COMMITTER_DATE: `${at} +0000` } }).trim();
      // Main at HQ: one merge every 3 minutes, the last one an hour ago. A quiet hour must not make a copy old.
      const hq = join(ctx.universeRoot, 'hq'), line: string[] = []; mkdirSync(hq, { recursive: true }); git(hq, ['init', '-q', '-b', 'main']);
      for (let i = 50; i >= 0; i--) { git(hq, ['-c', 'user.name=x', '-c', 'user.email=x@localhost', 'commit', '-q', '--allow-empty', '-m', `merge ${i}`], now - 3600 - i * 180); line.unshift(git(hq, ['rev-parse', 'HEAD'])); }
      git(hq, ['update-ref', 'refs/remotes/origin/main', line[0]!]);
      const homes = new Map<string, string>();
      /** A worker whose copy of main is `behind` merges old. */
      const worker = (host: string, behind: number): string => {
        const home = join(ctx.universeRoot, host), mirror = join(home, 'mirror/elanous-agent.git'), repo = join(home, 'source/elanous-agent'); mkdirSync(join(home, 'mirror'), { recursive: true });
        git(home, ['clone', '-q', '--bare', hq, mirror]); git(mirror, ['update-ref', 'refs/heads/main', line[behind]!]); git(home, ['clone', '-q', mirror, repo]);
        git(repo, ['update-ref', 'refs/remotes/origin/main', line[behind]!]); writeFileSync(join(repo, '.git/elanous-source-tree-managed'), '');
        writeFileSync(join(home, '.gitconfig'), `[url "${mirror}"]\n\tinsteadOf = ${URL}\n`); homes.set(host, home); return home;
      };
      const probe = probeScript(policy).split('\n').filter(l => /echo "repo=\$R"|main_sha=|mirror_clean=|source_managed=|source_whole=/u.test(l)).join('\n');
      const main = (host: string) => git(join(homes.get(host)!, 'mirror/elanous-agent.git'), ['rev-parse', 'refs/heads/main']);
      const ssh: SweepDeps['ssh'] = async (host, script) => {
        const asked = script.includes('echo "repo=$R"'), startMs = Date.now();
        const r = spawnSync('bash', ['-c', asked ? probe : script], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: homes.get(host)!, GIT_CONFIG_NOSYSTEM: '1' } });
        return { status: r.status, stdout: asked ? [r.stdout, ...GOOD, `epoch=${Math.floor(Date.now() / 1000)}`].join('\n') : r.stdout, stderr: r.stderr, startMs, endMs: Date.now() };
      };
      const fact = (host: string, lagH?: number): HostFact => ({ host, state: 'active', roles: ['gate'], hq: false, paid: true, paidApproved: true, priority: 1, ncpu: 8, note: null, source: 'ledger', health: 'healthy', registryHealth: 'ready', tags: ['billing:spot'],
        ...(lagH !== undefined && { readiness: { verdict: 'ready', at: new Date().toISOString(), failed: [], repoLagH: lagH } satisfies ReadinessRow }) });
      let sent: string[] = [], rows: ReadinessRow[] = [];
      const sweep = async (hosts: HostFact[], more: { cut?: boolean; moment?: 'start' } = {}) => {
        sent = []; rows = [];
        const report = await sweepReadiness({ policy, done: null, hosts, now: () => new Date(), ssh, role: { hqVersion: null, maxPatchLag: 0, main: liveMainLine(20_000, hq) }, moment: more.moment, // 출처: #53734 a local git answers in under a second
          writeRows: rs => { rows.push(...rs.map(r => r.row)); return rs.length; },
          apply: async (action, h) => { if (action !== 'main-copy') return false; sent.push(h.host); return !more.cut && refreshMainCopy(h.host, ssh, 20_000, hq, dir => join(homes.get(h.host)!, dir)); } }); // 출처: #53734
        return report.results.map(r => `${r.host} ${r.outcome} ${r.failed.join(',')}`.trim());
      };
      const wrong: string[] = [], same = (what: string, got: unknown, want: unknown) => { try { assert.deepEqual(got, want); } catch { wrong.push(`${what}: ${JSON.stringify(got)} not ${JSON.stringify(want)}`); } };
      // 12-24 03:55: copies without checks stood still for 145 minutes. 48 merges here are 144 minutes.
      worker('old', 48); worker('near', 9);
      same('old copy', [await sweep([fact('old'), fact('near')]), sent, main('old') === line[0], main('near') === line[9], rows.map(r => r.repoLagH)], [['old ready', 'near ready'], ['old'], true, true, [0, 0]]);
      same('asked again', [await sweep([fact('old')]), sent], [['old ready'], []]);
      // Between the two numbers: sent, but it may work on. Past the last one it gets nothing new until the commits arrive.
      worker('between', Math.ceil(copy.refreshMin / 3) + 1); worker('cut', 48);
      same('not sent, not yet too old', [await sweep([fact('between')], { cut: true }), sent], [['between ready'], ['between']]);
      same('not sent and too old', await sweep([fact('cut'), fact('near', 0)], { cut: true }), ['cut not-ready repo_fresh', 'near ready']);
      // Nobody gets them: the fault is on this side, and closing every worker would stop all work.
      same('nobody is sent any', await sweep([fact('cut', 2), fact('near', 2)], { cut: true }), ['cut ready', 'near ready']);
      // A copy with commits HQ has not read yet is no old copy, and its main is not moved back.
      const ahead = worker('ahead', 0), mirror = join(ahead, 'mirror/elanous-agent.git');
      const newer = git(mirror, ['-c', 'user.name=x', '-c', 'user.email=x@localhost', 'commit-tree', '-p', line[0]!, '-m', 'newer', `${line[0]}^{tree}`]); git(mirror, ['update-ref', 'refs/heads/main', newer]);
      same('newer than HQ', [await sweep([fact('ahead')]), sent, await refreshMainCopy('ahead', ssh, 20_000, hq, () => mirror), main('ahead') === newer], [['ahead ready'], [], false, true]); // 출처: #53734
      // 12-23: a transfer cut in the middle, a source folder nobody marked, a mirror folder with something else in it. Each is named when a worker is new; one at work is not closed for it.
      const broken: Array<[string, (home: string) => void]> = [
        ['source_whole', h => { const cut = join(h, 'source/elanous-agent/.git/objects/pack/tmp_pack_cut'), then = new Date((now - 1200) * 1000); writeFileSync(cut, ''); utimesSync(cut, then, then); }],
        ['source_managed', h => { execFileSync('rm', [join(h, 'source/elanous-agent/.git/elanous-source-tree-managed')]); }],
        ['history_whole', h => { writeFileSync(join(h, 'source/elanous-agent/.git/shallow'), `${'1'.repeat(40)}\n`); }],
      ];
      for (const [check, spoil] of broken) {
        worker(check, 0); spoil(homes.get(check)!);
        const said = [(await sweep([fact(check)], { moment: 'start' }))[0], (await sweep([fact(check)]))[0]];
        if (!said[0]!.includes(check) || said[1] !== `${check} ready`) wrong.push(`${check}: ${said.join(' | ')}`);
      }
      return wrong.length ? simWorldFailure(wrong.join('\n'), wrong.join(' · ').slice(0, 900)) : { ok: true };
    } catch (error) { return simWorldFailure((error instanceof Error ? error.stack ?? error.message : String(error)).replace(/\s+/gu, ' ').slice(0, 900)); }
  },
}];
