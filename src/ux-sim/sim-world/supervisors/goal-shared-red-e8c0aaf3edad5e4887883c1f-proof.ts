// Exercise the actual PR landing orchestration with fake external devices.
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-E8C0AAF3EDAD5E4887883C1F-PROOF',
  title: 'Reused main-base PR lands normally',
  async run(ctx) {
    // Fake hosting service: an existing unrelated open PR is a separate record.
    const prs = new Map([
      ['https://github.com/example/repo/pull/26022', { base: 'main', branch: 'feat/guard', body: 'reused change', files: { 'feature.txt': 'feature change\n' }, state: 'OPEN' }],
      ['https://github.com/example/repo/pull/26023', { base: 'main', branch: 'feat/other', body: 'unrelated change', files: { 'other.txt': 'unrelated change\n' }, state: 'OPEN' }],
    ]);
    const lines: string[] = [];
    let merges = 0;
    const deps: PrLandDeps = {
      prodFreezeRoot: ctx.universeRoot,
      sleep: async () => {},
      currentBranch: () => 'feat/guard',
      resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
      run: (cmd, args) => {
        if (cmd === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
        if (cmd === 'git' && args[0] === 'config') return { ok: true, out: 'https://github.com/example/repo.git' };
        if (cmd === 'git' && args[0] === 'remote') return { ok: true, out: 'origin' };
        if (cmd === 'git' && args[0] === 'rev-parse') return { ok: true, out: ctx.universeRoot };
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
      listOpenPrs: () => [],
      out: { log: line => lines.push(line), error: line => lines.push(line) },
      manager: {
        findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: 'https://github.com/example/repo/pull/26022' }),
        upsertPr: ({ branch, body, base }: { branch: string; body: string; base?: string }) => {
          const found = [...prs.entries()].find(([, pr]) => pr.branch === branch && pr.state === 'OPEN');
          if (!found) return { ok: false, reason: 'gh', detail: 'PR not found' };
          const [url, pr] = found;
          pr.body = body;
          if (base) pr.base = base;
          return { ok: true, url, reused: true };
        },
        mergePrOutcome: (url: string) => {
          const pr = prs.get(url);
          if (!pr || pr.state !== 'OPEN') return { ok: false, kind: 'error' };
          merges++;
          pr.state = 'MERGED';
          return { ok: true, kind: 'merged' };
        },
      } as unknown as PrLandDeps['manager'],
    };
    const savedTrack = process.env.ELANOUS_TRACK;
    delete process.env.ELANOUS_TRACK;
    let code: number;
    try { code = await runPrLand({ body: 'Human-requested atomic PR landing.' }, deps); }
    finally { if (savedTrack !== undefined) process.env.ELANOUS_TRACK = savedTrack; }
    ctx.recorder.event('landing', { code, merges, lines });
    if (code !== 0 || merges !== 1 || prs.get('https://github.com/example/repo/pull/26022')?.state !== 'MERGED' || !lines.includes('✓ merge: squash https://github.com/example/repo/pull/26022 → main'))
      return simWorldFailure(`landing failed: ${JSON.stringify({ code, merges, lines })}`, 'reused PR did not land');
    const unrelated = prs.get('https://github.com/example/repo/pull/26023');
    if (!unrelated || unrelated.base !== 'main' || unrelated.branch !== 'feat/other' || unrelated.body !== 'unrelated change' || unrelated.state !== 'OPEN' || JSON.stringify(unrelated.files) !== '{"other.txt":"unrelated change\\n"}')
      return simWorldFailure(`unrelated PR changed: ${JSON.stringify(unrelated)}`, 'unrelated PR changed');
    return { ok: true };
  },
}];
