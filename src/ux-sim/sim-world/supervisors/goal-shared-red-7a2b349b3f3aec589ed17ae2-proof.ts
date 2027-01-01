import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand as realRunPrLand, type PrLandDeps, type PrLandOpts } from '../../../cli/pr-cli.js';
import type { HeavyRemoteInput, HeavyRemoteResult } from '../../../cli/pr-land-heavy-remote.js';
import type { PrLandRemoteGitInput, PrLandRemoteGitResult } from '../../../cli/pr-land-remote-git.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import type { SimWorldScenario } from '../types.js';

let freezeRoot = '';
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
  const deps: PrLandDeps = {
    prodFreezeRoot: freezeRoot,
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
    runHeavyRemote,
    runRemoteGit: runRemoteGit ?? ((input) => ({ ok: true, resultHead: input.head, host: input.host })),
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => opts.pr ? { status: 'ok OUTPUT', url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022` } : ({ status: 'NOT_FOUND' }),
      upsertPr: () => ({ ok: true, url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022`, reused: true }),
      mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; },
    } as unknown as PrLandDeps['manager'],
  };
  return realRunPrLand({ body: 'Human-requested atomic PR landing.', ...opts }, deps).then((code) => ({ code, lines, merges: () => merges, waits, baseReads: baseRead, finalBaseReads: finalBaseRead, finalBaseTargets, gitCommands, ghCommands }));
}


export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-7A2B349B3F3AEC589ED17AE2-PROOF',
  title: 'Heavy remote base read backoff recovers',
  async run(ctx) {
    const saved = { ...process.env };
    try {
      freezeRoot = join(ctx.universeRoot, 'freeze');
      const state = join(ctx.universeRoot, 'state');
      mkdirSync(freezeRoot, { recursive: true });
      mkdirSync(state, { recursive: true });
      process.env.ELANOUS_STATE_DIR = state;
      process.env.RESOURCE_FACTS_LEDGER = join(ctx.universeRoot, 'events.jsonl');
      process.env.RESOURCE_FACTS_POLICY = join(ctx.universeRoot, 'absent-policy.json');
      delete process.env.ELANOUS_TRACK;
      delete process.env.ELANOUS_TRAIN_RUNNER;
      recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian',
        actor: { id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1', owner: 'RES',
          meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' } } }], process.env.RESOURCE_FACTS_LEDGER);
      resetResourceFactsCache();
      resetEffectiveInstanceRoot();
      const unrelated = join(ctx.universeRoot, 'unrelated-pr.txt');
      writeFileSync(unrelated, 'unrelated PR changes\n');
      const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [
        { ok: false, out: '', err: 'temporary gh read failure 1' },
        { ok: false, out: '', err: 'temporary gh read failure 2' },
        { ok: true, out: JSON.stringify({ baseRefName: 'main', url: PR_URL }) },
      ]);
      // source: src/cli/pr-land-base-read.ts (OPT #24215)
      assert.deepEqual(result.waits, [1000, 3000]);
      // The fourth read is the separate pre-merge recheck.
      assert.equal(result.baseReads, 4);
      assert.equal(result.code, 0);
      assert.equal(result.merges(), 1);
      assert.ok(result.lines.includes('⚠ heavy-remote: gh pr view base read attempt 1/3 stderr: temporary gh read failure 1'));
      assert.ok(result.lines.includes('⚠ heavy-remote: gh pr view base read attempt 2/3 stderr: temporary gh read failure 2'));
      assert.ok(result.lines.includes(`✓ merge: squash ${PR_URL} → main`));
      assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated PR changes\n');
      ctx.recorder.event('landing.backoff', { waits: result.waits, reads: result.baseReads, merges: result.merges() });
      return { ok: true };
    } finally {
      for (const key of ['ELANOUS_STATE_DIR', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY', 'ELANOUS_TRACK', 'ELANOUS_TRAIN_RUNNER']) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
      resetResourceFactsCache();
      resetEffectiveInstanceRoot();
    }
  },
}];
