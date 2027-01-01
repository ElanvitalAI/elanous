// The landing command is real; only GitHub, git, and the heavy gate are fake devices.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { CmdRunner } from '../../../autopilot/pr-manager.js';
import type { RunningRunsResult } from '../../../self-implement/running-runs.js';
import type { SimWorldScenario } from '../types.js';

const PR_URL = 'https://github.com/example/repo/pull/26022';
const HEAD = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const MERGE = 'c'.repeat(40);
const BASE = 'release/confirmed';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-C7CDCD1B2B6952C7C993818D-PROOF',
  title: 'Heavy remote accepts a confirmed non-main final base',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'resource-events.jsonl');
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    process.env.RESOURCE_FACTS_POLICY = join(ctx.universeRoot, 'no-policy.json');
    recordWorldEvents([{ event: 'world-actor', at: '2026-12-30T00:00:00.000Z', by: 'sim:heavy-remote',
      actor: { id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1', owner: 'sim',
        meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' } } }], ledger);

    let merges = 0;
    let finalReads = 0;
    const remoteRefs: string[] = [];
    const run: CmdRunner = (command, args) => {
      if (command === 'git' && args[0] === 'rev-parse') {
        return { ok: true, out: args[1] === 'HEAD' ? `${HEAD}\n` : `${MAIN}\n`, err: '' };
      }
      if (command === 'git' && args[0] === 'diff') return { ok: true, out: 'src/cli/pr-cli.ts\n', err: '' };
      if (command === 'git' && args[0] === 'remote') {
        if (args[1] === 'get-url') return { ok: true, out: 'https://github.com/example/repo.git\n', err: '' };
        return { ok: true, out: 'origin\n', err: '' };
      }
      if (command === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${MAIN}\trefs/heads/main\n`, err: '' };
      if (command === 'gh' && args[0] === 'api') {
        if (String(args[1] ?? '').includes('/git/ref/heads/')) remoteRefs.push(args[1]!);
        if (String(args[1] ?? '').includes('/git/ref/heads/main')) return { ok: true, out: `${MAIN}\n`, err: '' };
        if (String(args[1] ?? '').includes('/pulls/')) return { ok: true, out: 'example/repo\n', err: '' };
        return { ok: true, out: `${MAIN}\n`, err: '' };
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        const jsonIndex = args.indexOf('--json');
        const fields = jsonIndex >= 0 ? args[jsonIndex + 1] : '';
        if (fields === 'url') return { ok: true, out: JSON.stringify({ url: PR_URL }), err: '' };
        if (fields === 'baseRefName,url') {
          if (merges > 0) finalReads++;
          const baseRefName = BASE;
          return { ok: true, out: JSON.stringify({ baseRefName, url: PR_URL }), err: '' };
        }
        if (fields === 'baseRefName') return { ok: true, out: `${BASE}\n`, err: '' };
        if (fields?.includes('mergeCommit')) return { ok: true, out: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: MERGE } }), err: '' };
        if (fields?.includes('headRefOid')) return { ok: true, out: JSON.stringify({ headRefOid: HEAD, headRefName: 'feat/guard',
          headRepository: { name: 'repo' }, headRepositoryOwner: { login: 'example' }, baseRefName: BASE, state: 'OPEN', isDraft: false, url: PR_URL }), err: '' };
        if (fields?.includes('labels')) return { ok: true, out: '', err: '' };
        if (fields?.includes('mergeable')) return { ok: true, out: 'MERGEABLE\n', err: '' };
      }
      return { ok: true, out: '', err: '' };
    };
    const logs: string[] = [];
    const errors: string[] = [];
    const deps: PrLandDeps = {
      run,
      currentBranch: () => 'feat/guard',
      resolveBase: () => 'origin/main',
      prodFreezeRoot: join(ctx.universeRoot, 'freeze'),
      listUnfinishedRuns: () => [],
      queryRunningRuns: () => ({ entries: [], counts: { running: 0, 'probable-running': 0, 'ended-unclosed': 0, unknown: 0 }, total: 0,
        countedStatuses: [], quantities: {} as RunningRunsResult['quantities'], observation: {} as RunningRunsResult['observation'],
        ledger: {} as RunningRunsResult['ledger'], pty: {} as RunningRunsResult['pty'] }),
      listOpenPrs: () => [],
      out: { log: (message) => logs.push(message), error: (message) => errors.push(message) },
      sleep: async () => {},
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
      runIosGate: () => true,
      runPwaGate: () => true,
      runHeavyRemote: () => ({ ok: true, host: 'msb1', source: 'remote', elapsedMs: 1, evidencePath: join(ctx.universeRoot, 'heavy.json') }),
      runRemoteGit: (input) => ({ ok: true, resultHead: input.head, host: input.host }),
      manager: {
        findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
        mergePrOutcome: () => { merges += 1; return { ok: true, kind: 'merged' }; },
      } as unknown as PrLandDeps['manager'],
    };

    const previousTrainRunner = process.env.ELANOUS_TRAIN_RUNNER;
    process.env.ELANOUS_TRAIN_RUNNER = '1';
    const result = await runPrLand({ pr: '26022', expectedHead: HEAD, base: BASE, heavyRemote: true }, deps);
    if (previousTrainRunner === undefined) delete process.env.ELANOUS_TRAIN_RUNNER;
    else process.env.ELANOUS_TRAIN_RUNNER = previousTrainRunner;
    assert.equal(result, 0, JSON.stringify({ logs, errors }));
    // Independent literal checks: completed landing and the exact confirmed final base.
    assert.equal(merges, 1);
    assert.equal(finalReads, 1);
    assert.ok(remoteRefs.includes('repos/example/repo/git/ref/heads/release/confirmed'));
    assert.ok(logs.includes(`✓ merge: squash ${PR_URL} → release/confirmed`));
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-65150-PROOF',
  title: 'A completed landing reports its actual base',
  async run(ctx) {
    return simWorldScenarios[0]!.run(ctx);
  },
}];
