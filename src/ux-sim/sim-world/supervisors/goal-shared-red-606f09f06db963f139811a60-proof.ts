import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { runPrLand as realRunPrLand, type PrLandDeps, type PrLandOpts } from '../../../cli/pr-cli.js';
import type { HeavyRemoteInput, HeavyRemoteResult } from '../../../cli/pr-land-heavy-remote.js';
import type { PrLandRemoteGitInput, PrLandRemoteGitResult } from '../../../cli/pr-land-remote-git.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR_URL = 'https://github.com/example/repo/pull/26022';
const passingHeavyRemote: (input: HeavyRemoteInput) => HeavyRemoteResult = (input) => ({
  ok: true,
  source: 'remote',
  elapsedMs: 0,
  evidencePath: `${input.pr}.json`,
  host: 'msb1',
});
const failingHeavyRemote: (input: HeavyRemoteInput) => HeavyRemoteResult = (input) => ({
  ok: false,
  source: 'unmeasured',
  reason: 'gate-rc-19',
  elapsedMs: 1,
  evidencePath: `${input.pr}.json`,
});

function land(
  root: string,
  prBase: string,
  opts: PrLandOpts = {},
  baseReads: Array<{ ok: boolean; out: string; err?: string }> = [],
  finalBaseReads: Array<{ ok: boolean; out: string; err?: string }> = [],
  runHeavyRemote: (input: HeavyRemoteInput) => HeavyRemoteResult = passingHeavyRemote,
  runRemoteGit?: (input: PrLandRemoteGitInput) => PrLandRemoteGitResult,
  remoteIdentity: { head: string; main: string; sourceRepository: string; baseRepository: string } = {
    head: 'a'.repeat(40), main: 'b'.repeat(40),
    sourceRepository: 'example/repo', baseRepository: 'example/repo',
  },
  mainTips: readonly string[] = [],
) {
  const lines: string[] = [];
  const waits: number[] = [];
  let merges = 0;
  let baseRead = 0;
  let finalBaseRead = 0;
  let mainTipRead = 0;
  const finalBaseTargets: string[] = [];
  const gitCommands: string[] = [];
  const ghCommands: string[] = [];
  const gates: string[] = [];
  const remoteBases: Array<string | undefined> = [];
  const pullRequests = { '26022': { state: 'OPEN' }, '26023': { state: 'OPEN', title: 'Other work', base: 'main', head: 'dddddddddddddddddddddddddddddddddddddddd' } };
  const deps: PrLandDeps = {
    prodFreezeRoot: root,
    sleep: async (ms) => { waits.push(ms); },
    currentBranch: () => 'feat/guard',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git') gitCommands.push(args.join(' '));
      if (command === 'gh') ghCommands.push(args.join(' '));
      if (command === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${remoteIdentity.main}\trefs/heads/main\n` };
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view' && args[args.indexOf('--json') + 1] === 'url') {
        return { ok: true, out: JSON.stringify({ url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022` }) };
      }
      if (command === 'gh' && args[0] === 'api' && String(args[1] ?? '').includes('/pulls/')) return { ok: true, out: `${remoteIdentity.baseRepository}\n` };
      if (command === 'gh' && args[0] === 'api') return { ok: true,
        out: mainTips[Math.min(mainTipRead++, mainTips.length - 1)] ?? remoteIdentity.main };
      if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? `https://github.com/${remoteIdentity.sourceRepository}.git` : 'origin' };
      if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? remoteIdentity.head : args[2] === `${'c'.repeat(40)}^1` || args[2] === 'origin/main' ? remoteIdentity.main : '/tmp/guard-test' };
      if (command === 'gh' && args.some((arg) => arg.includes('mergeCommit'))) return { ok: true, out: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } }) };
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: 'src/cli/x.ts\n' };
      if (command === 'gh' && opts.heavyRemote && args.includes('--json') && args.some((arg) => arg.includes('headRefOid'))) {
        const [headOwner, headName] = remoteIdentity.sourceRepository.split('/');
        return { ok: true, out: JSON.stringify({ headRefOid: remoteIdentity.head, headRefName: 'feat/guard',
          headRepository: { name: headName }, headRepositoryOwner: { login: headOwner },
          baseRefName: prBase, state: 'OPEN', isDraft: false,
          url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022` }) };
      }
      if (command === 'gh' && opts.heavyRemote && args.includes('--json') && args.some((arg) => arg.includes('baseRefName')) && args[args.indexOf('--json') + 1] === 'baseRefName,url') {
        if (merges > 0) finalBaseTargets.push(args[2] ?? '');
        const response = merges > 0 ? finalBaseReads[finalBaseRead++] : baseReads[baseRead++];
        return response ?? { ok: true, out: JSON.stringify({ baseRefName: prBase, url: PR_URL }) };
      }
      if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: `${prBase}\n` };
      return { ok: true, out: '' };
    },
    listUnfinishedRuns: () => [],
    queryRunningRuns: () => { throw new Error('observation unavailable'); },
    runTypecheckGate: () => true,
    runIsolationGate: () => true,
    runMockModuleRestoreGate: () => true,
    runModelHardcodeGate: () => true,
    runDaemonPortGate: () => true,
    runPublicLeakGate: () => 0,
    runExportLeakCheck: () => ({ measured: true, hits: [] }),
    runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
    runTestInterferenceGate: async () => 0,
    runLandGlobalChecks: () => true,
    runAndroidGate: () => true,
    runPwaGate: () => true,
    runIosGate: () => true,
    runHeavyRemote: (input) => { gates.push(input.main); return runHeavyRemote(input); },
    runRemoteGit: (input) => { remoteBases.push(input.baseRef); return runRemoteGit ? runRemoteGit(input) : { ok: true, resultHead: input.head, host: input.host }; },
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => opts.pr ? { status: 'ok OUTPUT', url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022` } : ({ status: 'NOT_FOUND' }),
      upsertPr: () => ({ ok: true, url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022`, reused: true }),
      mergePrOutcome: (url: string) => { if (url !== PR_URL) throw new Error('unexpected PR merge'); merges++; pullRequests['26022'].state = 'MERGED'; return { ok: true, kind: 'merged' }; },
    } as unknown as PrLandDeps['manager'],
  };
  return realRunPrLand({ body: 'Human-requested atomic PR landing.', ...opts }, deps).then((code) => ({ code, lines, merges: () => merges, waits, baseReads: baseRead, finalBaseReads: finalBaseRead, finalBaseTargets, gitCommands, ghCommands, gates, remoteBases, pullRequests }));
}


export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-606F09F06DB963F139811A60-PROOF',
  title: 'Heavy remote lands a confirmed non-main base',
  async run(ctx) {
    const previous = process.env.ELANOUS_TRAIN_RUNNER;
    process.env.ELANOUS_TRAIN_RUNNER = '1';
    try {
      const result = await land(ctx.universeRoot, 'bench/release', {
        cwd: ctx.universeRoot, heavyRemote: true, pr: '26022', base: 'bench/release',
        expectedHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      });
      assert.equal(result.code, 0, `confirmed non-main landing: ${result.lines.join(' | ')}`);
      assert.equal(result.merges(), 1, 'one merge');
      assert.deepEqual(result.gates, ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], 'gate measured target SHA');
      assert.deepEqual(result.remoteBases, ['bench/release'], 'remote Git fetches target branch');
      assert.ok(result.ghCommands.includes('api repos/example/repo/git/ref/heads/bench/release --jq .object.sha'), 'target repository and branch');
      assert.deepEqual(result.pullRequests['26023'], { state: 'OPEN', title: 'Other work', base: 'main', head: 'dddddddddddddddddddddddddddddddddddddddd' }, 'unrelated PR unchanged');
      assert.equal(result.pullRequests['26022'].state, 'MERGED');
      assert.ok(result.ghCommands.every((command) => !command.includes('26023')), 'unrelated PR never addressed');
      const retarget = await land(ctx.universeRoot, 'bench/release', {
        cwd: ctx.universeRoot, heavyRemote: true, pr: '26022', base: 'bench/release',
        expectedHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }, [{ ok: true, out: JSON.stringify({ baseRefName: 'main', url: PR_URL }) }]);
      assert.equal(retarget.code, 1, 'retarget is refused');
      assert.equal(retarget.merges(), 0, 'retarget never merges');
      ctx.recorder.event('confirmed-base', { code: result.code, target: 'bench/release', merges: result.merges() });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_TRAIN_RUNNER;
      else process.env.ELANOUS_TRAIN_RUNNER = previous;
    }
  },
}];
