import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-15F556F40FF77D04A0668EE0-PROOF',
  title: 'Heavy remote refuses an unreadable base',
  async run(ctx) {
    const keys = ['ELANOUS_STATE_DIR', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY', 'ELANOUS_TRACK', 'ELANOUS_TRAIN_RUNNER'] as const;
    const saved = keys.map(key => process.env[key]);
    const unrelated = join(ctx.universeRoot, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    process.env.RESOURCE_FACTS_LEDGER = join(ctx.universeRoot, 'events.jsonl');
    process.env.RESOURCE_FACTS_POLICY = join(ctx.universeRoot, 'absent-policy.json');
    delete process.env.ELANOUS_TRACK;
    delete process.env.ELANOUS_TRAIN_RUNNER;
    recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian',
      actor: { id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1', owner: 'RES',
        meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' } } }], process.env.RESOURCE_FACTS_LEDGER);
    resetResourceFactsCache();
    resetEffectiveInstanceRoot();
    let reads = 0;
    let merges = 0;
    const lines: string[] = [];
    const url = 'https://github.com/example/repo/pull/26022';
    const head = 'a'.repeat(40);
    const main = 'b'.repeat(40);
    const deps: PrLandDeps = {
      prodFreezeRoot: ctx.universeRoot,
      sleep: async () => {},
      currentBranch: () => 'feat/guard',
      resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
      run: (command, args) => {
        if (command === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${main}\trefs/heads/main\n` };
        if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
        if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? head : args[2] === 'origin/main' ? main : ctx.universeRoot };
        if (command === 'git' && args[0] === 'diff') return { ok: true, out: 'src/cli/x.ts\n' };
        if (command === 'gh' && args[0] === 'api') return { ok: true, out: String(args[1]).includes('/pulls/') ? 'example/repo\n' : main };
        if (command === 'gh' && args.includes('--json') && args[args.indexOf('--json') + 1] === 'url') return { ok: true, out: JSON.stringify({ url }) };
        if (command === 'gh' && args.includes('--json') && args.some(arg => arg.includes('headRefOid'))) return { ok: true, out: JSON.stringify({ headRefOid: head, headRefName: 'feat/guard', headRepository: { name: 'repo' }, headRepositoryOwner: { login: 'example' }, baseRefName: 'main', state: 'OPEN', isDraft: false, url }) };
        if (command === 'gh' && args.includes('--json') && args[args.indexOf('--json') + 1] === 'baseRefName,url') { reads++; return { ok: false, out: '', err: 'unavailable' }; }
        if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
        return { ok: true, out: '' };
      },
      listUnfinishedRuns: () => [], queryRunningRuns: () => { throw new Error('unavailable'); },
      runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
      runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
      runExportLeakCheck: () => ({ measured: true, hits: [] }), runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
      runTestInterferenceGate: async () => 0, runLandGlobalChecks: () => true,
      runAndroidGate: () => true, runPwaGate: () => true, runIosGate: () => true,
      runHeavyRemote: input => ({ ok: true, source: 'remote', elapsedMs: 0, evidencePath: `${input.pr}.json`, host: 'msb1' }),
      runRemoteGit: input => ({ ok: true, resultHead: input.head, host: input.host }),
      listOpenPrs: () => [], out: { log: line => lines.push(line), error: line => lines.push(line) },
      manager: {
        findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url }),
        upsertPr: () => ({ ok: true, url, reused: true }),
        mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; },
      } as unknown as PrLandDeps['manager'],
    };
    try {
      const code = await runPrLand({ body: 'Human-requested atomic PR landing.', heavyRemote: true, pr: '26022', base: 'main', expectedHead: head }, deps);
      const intact = readFileSync(unrelated, 'utf8') === 'unrelated pull request change\n';
      ctx.recorder.event('landing.checked', { code, reads, merges, intact, lines });
      // source: src/cli/pr-cli-base-guard.test.ts — the shared failure requires exactly three reads.
      if (code !== 1 || reads !== 3 || merges !== 0 || !intact || !lines.some(line => line.includes('PR base 조회 불가 (3회)'))) {
        return simWorldFailure(`landing: code=${code} reads=${reads} merges=${merges} intact=${intact} lines=${lines.join('|')}`, 'unreadable-base');
      }
      return { ok: true };
    } finally {
      keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
      resetResourceFactsCache();
      resetEffectiveInstanceRoot();
    }
  },
}];
