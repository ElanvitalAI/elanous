import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-AF7083EBA43AB2B5DAC9D772-PROOF',
  title: 'Heavy remote landing retries final base reads and reports stderr',
  async run(ctx) {
    const old = { ...process.env };
    const root = join(ctx.universeRoot, 'landing');
    mkdirSync(root, { recursive: true });
    const unrelated = join(root, 'other-pr.txt');
    writeFileSync(unrelated, 'unrelated PR changes\n');
    process.env.ELANOUS_STATE_DIR = join(root, 'state');
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'ledger.jsonl');
    process.env.RESOURCE_FACTS_POLICY = join(root, 'absent.json');
    delete process.env.ELANOUS_TRACK;
    delete process.env.ELANOUS_TRAIN_RUNNER;
    recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian', actor: { id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1', owner: 'RES', meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' } } }], process.env.RESOURCE_FACTS_LEDGER);
    resetResourceFactsCache(); resetEffectiveInstanceRoot();
    const url = 'https://github.com/example/repo/pull/26022';
    const head = 'a'.repeat(40), main = 'b'.repeat(40);
    let merges = 0, reads = 0;
    const lines: string[] = [], waits: number[] = [];
    const deps: PrLandDeps = {
      prodFreezeRoot: root, sleep: async ms => { waits.push(ms); }, currentBranch: () => 'feat/guard', resolveBase: () => 'origin/main',
      run: (command, args) => {
        if (command === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${main}\trefs/heads/main\n` };
        if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
        if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? head : args[2] === `${'c'.repeat(40)}^1` || args[2] === 'origin/main' ? main : root };
        if (command === 'git' && args[0] === 'diff') return { ok: true, out: 'src/cli/x.ts\n' };
        if (command === 'gh' && args[0] === 'api') return { ok: true, out: String(args[1]).includes('/pulls/') ? 'example/repo\n' : main };
        if (command === 'gh' && args.includes('--json') && args[args.indexOf('--json') + 1] === 'url') return { ok: true, out: JSON.stringify({ url }) };
        if (command === 'gh' && args.some(a => a.includes('mergeCommit'))) return { ok: true, out: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } }) };
        if (command === 'gh' && args.some(a => a.includes('headRefOid'))) return { ok: true, out: JSON.stringify({ headRefOid: head, headRefName: 'feat/guard', headRepository: { name: 'repo' }, headRepositoryOwner: { login: 'example' }, baseRefName: 'main', state: 'OPEN', isDraft: false, url }) };
        if (command === 'gh' && args[args.indexOf('--json') + 1] === 'baseRefName,url') {
          if (merges && ++reads === 1) return { ok: true, out: '', err: 'temporary final read failure' };
          return { ok: true, out: JSON.stringify({ baseRefName: 'main', url }) };
        }
        return { ok: true, out: '' };
      },
      listUnfinishedRuns: () => [], queryRunningRuns: () => { throw new Error('observation unavailable'); },
      runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
      runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
      runExportLeakCheck: () => ({ measured: true, hits: [] }), runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
      runTestInterferenceGate: async () => 0, runLandGlobalChecks: () => true, runAndroidGate: () => true, runPwaGate: () => true, runIosGate: () => true,
      runHeavyRemote: input => ({ ok: true, source: 'remote', elapsedMs: 0, evidencePath: `${input.pr}.json`, host: 'msb1' }),
      runRemoteGit: input => ({ ok: true, resultHead: input.head, host: input.host }), listOpenPrs: () => [],
      out: { log: line => lines.push(line), error: line => lines.push(line) },
      manager: { findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url }), upsertPr: () => ({ ok: true, url, reused: true }), mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; } } as unknown as PrLandDeps['manager'],
    };
    try {
      const code = await runPrLand({ body: 'Human-requested atomic PR landing.', heavyRemote: true, pr: '26022', base: 'main', expectedHead: head, cwd: root }, deps);
      if (code !== 0 || merges !== 1 || reads !== 2 || JSON.stringify(waits) !== '[1000]' || !lines.includes('✓ merge: squash https://github.com/example/repo/pull/26022 → main')) return simWorldFailure('final empty base was not retried to a successful landing', JSON.stringify({ code, merges, reads, waits, lines }));
      if (!lines.includes('⚠ heavy-remote: final gh pr view base read attempt 1/3 stderr: temporary final read failure')) return simWorldFailure('final gh stderr was not observed', JSON.stringify(lines));
      if (readFileSync(unrelated, 'utf8') !== 'unrelated PR changes\n') return simWorldFailure('unrelated PR changes were altered', 'unrelated PR changes were altered');
      ctx.recorder.event('landing-verified', { reads, merges });
      return { ok: true };
    } finally {
      for (const key of ['ELANOUS_STATE_DIR', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY', 'ELANOUS_TRACK', 'ELANOUS_TRAIN_RUNNER']) {
        if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
      }
      resetResourceFactsCache(); resetEffectiveInstanceRoot();
    }
  },
}];
