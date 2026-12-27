import { readFileSync } from 'node:fs';
import { resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { refreshLocalGitLatest, type LocalGitRunner, type OpenPrRecord } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { resolveCars } from '../../../land-graph/train/live.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export async function runLatestRefreshTimeout(root: string, retryOutcome: 'timeout' | 'partial' | 'success' = 'timeout', ageMs = 4 * 60_000) {
  const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
  const main = '1'.repeat(40);
  const head = '2'.repeat(40);
  const updatedHead = '3'.repeat(40);
  const liveHeads = new Map<string, string>();
  const diffRanges: string[] = [];
  const prs: OpenPrRecord[] = [101, 102].map(number => ({
    number, headRefOid: head, headRefName: `feat/${number}`, baseRefName: 'main',
    state: 'OPEN', isDraft: false, files: [{ path: 'src/example.ts' }],
  }));
  const prNumbers = prs.map(pr => pr.number);
  const target = { slug: null, cwd: root };
  const repo = { root, slug: null };
  const now = Date.now();
  const reads: LocalGitRunner = (_cwd, args) => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: args.at(-1) === 'refs/remotes/origin/main' ? main : liveHeads.get(args.at(-1)!) ?? head, stderr: '' };
    }
    if (args[0] === 'for-each-ref') {
      const prefix = args.at(-1)!;
      const stdout = prNumbers.map(n => {
        const ref = `${prefix}${n}`;
        return `${liveHeads.get(ref) ?? head} ${ref}`;
      }).join('\n');
      return { status: 0, stdout, stderr: '' };
    }
    if (args[0] === 'diff') {
      diffRanges.push(args.at(-1)!);
      return { status: 0, stdout: 'src/example.ts', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: '' };
  };
  const seeded = refreshLocalGitLatest(target, {
    stateRoot: root, repo: root, now: () => now - ageMs, policy, prNumbers, force: true,
    git: (cwd, args, timeout) => args[0] === 'fetch' ? { status: 0, stdout: '', stderr: '' } : reads(cwd, args, timeout),
  });
  if (!seeded.ok) throw new Error(seeded.reason);
  const attempts: Array<{ refs: number; timeout: number }> = [];
  const options = {
    stateRoot: root, repo: root, now: () => now, policy, prNumbers,
    git: ((cwd, args, timeout) => {
      if (args[0] !== 'fetch') return reads(cwd, args, timeout);
      attempts.push({ refs: args.filter(arg => arg.startsWith('+refs/pull/')).length, timeout });
      if (attempts.length > 1 && (retryOutcome === 'success' || (retryOutcome === 'partial' && attempts.length === 2))) {
        for (const spec of args.filter(arg => arg.startsWith('+refs/pull/'))) {
          liveHeads.set(spec.split(':')[1]!, updatedHead);
        }
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: null, stdout: '', stderr: 'spawnSync git ETIMEDOUT' };
    }) satisfies LocalGitRunner,
  };
  const refreshed = refreshLocalGitLatest(target, options);
  const prNow = (n: number, readAt = now) => resolveLandPrNow(n, {
    repo, stateRoot: root, now: () => readAt, policy, git: reads, snapshot: { fetchedAt: readAt, prs },
  });
  const d = { stateRoot: root, now: () => new Date(now), prNow: async (n: number) => prNow(n), listPrs: async () => prs, receipt: () => null } as unknown as LandDeps;
  const paths = { seatState: root, repo: root, tools: root, stateRoot: root, ledgerFile: '', landLock: '', predictorFile: '', knowhowFile: '' };
  const intake = await resolveCars(prNumbers, paths, d, undefined, () => null);
  const heads = prNumbers.map(n => prNow(n)?.head ?? null);
  // LAND-LOCAL-GIT-REFRESH-TIMEOUT: the latest attempt is a retained timeout → the wall is stale_max_sec ⊕ retained_grace_sec.
  const wallMs = (policy.localGitLatest.staleMaxSec + (policy.localGitLatest.retainedGraceSec ?? 0)) * 1000;
  const expired = prNow(prNumbers[0]!, now - ageMs + wallMs);
  const lastInGrace = prNow(prNumbers[0]!, now - ageMs + wallMs - 1);
  const repeat = refreshLocalGitLatest(target, options);
  return { intake, heads, head, updatedHead, main, diffRanges, attempts, refreshed, seeded, repeat, expired, lastInGrace, prNow, now, wallMs, ageMs };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LATEST-REFRESH-TIMEOUT-UNREADABLE',
  title: 'Train intake reads last good PR heads after two fetch timeouts',
  async run(ctx) {
    const result = await runLatestRefreshTimeout(ctx.universeRoot);
    const { intake, heads, head, attempts, refreshed, seeded, repeat, expired } = result;
    const warning = refreshed.state.lastFailure;
    ctx.recorder.event('latest-refresh-timeout', { attempts, heads, skipped: intake.skipped, warning: warning?.reason });
    const [first, retry] = attempts;
    const ok = attempts.length === 2 && !!first && !!retry && retry.refs > 0 && retry.refs < first.refs && retry.timeout > first.timeout
      && heads.every(value => value === head) && intake.skipped.length === heads.length && intake.skipped.every(row => row.why === `no same-head GREEN receipt @${head.slice(0, 12)}`)
      && refreshed.state.lastOkAt === seeded.state.lastOkAt && refreshed.state.failures === seeded.state.failures + 1
      && !!warning?.reason.includes('ETIMEDOUT') && repeat.state.failures === refreshed.state.failures && expired === null;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ attempts, heads, skipped: intake.skipped, warning }) };
  },
}];
