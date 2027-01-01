// Proves remote-first placement for the existing HQ local lane. Other lanes and
// a process-to-process CPU comparison are not covered by this scene.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRepositoryReferencedFileReader } from '../../../self-implement/goal-file-reader.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { loadReviewPlacementPolicy, placeSelfReview, type PlacementHost, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-PREP-OFF-HQ', title: 'A prepared worker takes an HQ local-lane review first',
  async run(ctx) {
    const prev = process.env.ELANOUS_STATE_DIR;
    const repo = join(ctx.universeRoot, 'worker-repo');
    const state = join(ctx.universeRoot, 'worker-state');
    mkdirSync(repo, { recursive: true }); mkdirSync(state, { recursive: true });
    process.env.ELANOUS_STATE_DIR = state;
    const git = (args: string[]) => {
      const r = spawnSync('git', ['-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    };
    const mustGit = (args: string[]) => { const r = git(args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    try {
      mustGit(['init', '-q', '-b', 'main']);
      writeFileSync(join(repo, 'change.ts'), 'export const value = 1;\n');
      writeFileSync(join(repo, 'neighbor.ts'), 'export function neighboringProof() { return 42; }\n');
      mustGit(['add', '.']); mustGit(['commit', '-qm', 'base']);
      const base = mustGit(['rev-parse', 'HEAD']);
      mustGit(['update-ref', 'refs/remotes/origin/main', base]);
      writeFileSync(join(repo, 'change.ts'), 'export const value = 2;\n');
      mustGit(['add', '.']); mustGit(['commit', '-qm', 'change']);
      const head = mustGit(['rev-parse', 'HEAD']);
      let prompt = '', localRuns = 0, remoteRuns = 0, releaseCount = 0;
      const sent: string[] = [], returned: Array<Record<string, unknown>> = [];
      const hosts: PlacementHost[] = [
        { host: 'hq-fixture', cap: 0, load1: 80, ncpu: 18 },
        { host: 'worker-fixture', cap: 2, load1: 1, ncpu: 8 },
      ];
      let available = hosts;
      const h = harness({ reviews: [] });
      delete h.deps.cpuMs; // the real count of this process
      const gh = h.deps.gh;
      h.deps.gh = (args, timeout) => {
        if (args[0] === 'pr' && args.includes('--json')) {
          const answer = gh(args, timeout);
          try { const row = JSON.parse(answer.stdout); if ('headRefOid' in row) row.headRefOid = head; if ('baseRefOid' in row) row.baseRefOid = base; return { ...answer, stdout: JSON.stringify(row) }; } catch { return answer; }
        }
        return gh(args, timeout);
      };
      h.deps.reviewRepositoryPath = repo;
      h.deps.git = args => args[0] === 'ls-remote' ? { status: 0, stdout: `${head}\trefs/heads/feature/review\n`, stderr: '' } : git(args);
      h.deps.readReferencedFile = createRepositoryReferencedFileReader(repo);
      h.deps.reviewPullRequest = (input, llm) => reviewPullRequest(input, async text => { prompt = text; await llm('fixture'); return 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none'; });
      const d: PlacementRunDeps = {
        hosts: () => ({ localCap: 0, hosts: available }), place: ({ candidates }) => candidates.map(c => c.host), isHq: () => true,
        brainChoices: () => host => ({ ok: true, role: 'review', host, id: 'fixture', provider: 'fixture', model: 'fixture', billing: 'subscription' as never, account: 'own-account', why: 'ready', skipped: [], failoverLeft: 0 }),
        claimLocalAcp: () => () => { releaseCount++; },
        ssh: async (host, command, opts) => {
          sent.push(command); if (opts.input) sent.push(opts.input.toString('utf8'));
          if (!command.includes(' self review ')) return { rc: 0 };
          assert.equal(host, 'worker-fixture'); remoteRuns++;
          const out = await runSelfReviewCliCommand(['5601'], { ...OPTS, json: true, noContextPack: true, intent: 'Inspect neighbor.ts:1' }, h.deps);
          if (out.failed) throw new Error(`remote review failed: ${JSON.stringify(out.results)} ${h.errs.join(' ')}`);
          return { rc: 0, stdout: Buffer.from(JSON.stringify(out.results)) };
        },
        localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
        mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'fixture', now: () => 0, sleep: async () => false, log: () => {},
      };
      const run = () => placeSelfReview({ localHost: 'hq-fixture', reviewArgv: ['5601', '--json'], prArgs: ['5601'], env: { NODE_ENV: 'test' },
        policy: { ...loadReviewPlacementPolicy(), localSlots: { terra: 1 } }, brain: { reviewer: 'terra' } as never,
        takeStdout: b => returned.push(...JSON.parse(b.toString())), runLocal: async () => { localRuns++; return 0; } }, d);
      assert.equal(await run(), 0);
      assert.equal(remoteRuns, 1); assert.equal(localRuns, 0);
      assert.match(prompt, /\+export const value = 2/);
      assert.match(prompt, /neighboringProof/);
      assert.equal(returned[0]?.reviewed, true);
      assert.equal(sent.some(s => /own-account.*(?:token|password)|\.credentials|\.claude|\.codex/u.test(s)), false);
      // The cost of the preparation stands on the review's own `start` row: a review adds no event of its own for evidence.
      const start = h.emitted.find(row => row.event === 'start')?.data;
      assert.equal(start?.pr, '5601');
      assert.ok(Number.isFinite(start?.contextCpuMs) && Number(start?.contextCpuMs) > 0, 'the preparation has no CPU number');
      assert.ok(start?.contextHost, 'the preparation names no host');
      available = [hosts[0]!];
      assert.equal(await run(), 0); assert.equal(localRuns, 1); assert.equal(releaseCount, 1);
      ctx.recorder.event('remote-first', { remoteRuns, localRuns, releaseCount, result: returned[0]?.reviewed, cpuMs: start?.contextCpuMs });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? (error.stack ?? error.message).replace(/\n/g, ' | ') : String(error), 'remote-first preparation'); }
    finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
  },
}];
