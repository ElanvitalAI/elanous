// GOAL-SHARED-RED-142049D5620005C3965568DC-PROOF — Heavy remote remeasures when main moves after first premerge stability check.
// Drives real runPrLand against fake git/gh/heavy-remote devices inside ctx.universeRoot.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import type { HeavyRemoteInput, HeavyRemoteResult } from '../../../cli/pr-land-heavy-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'GOAL-SHARED-RED-142049D5620005C3965568DC-PROOF';
const PR_NUM = '26022';
const HEAD = 'a'.repeat(40);
const OLD_MAIN = 'b'.repeat(40);
const NEW_MAIN = 'c'.repeat(40);
const MERGE_OID = 'd'.repeat(40);
const PR_URL = `https://github.com/example/repo/pull/${PR_NUM}`;

interface LandRunResult {
  readonly code: number;
  readonly measured: readonly string[];
  readonly merges: number;
  readonly lines: readonly string[];
  readonly remoteGitHeads: readonly string[];
}

async function runScenarioLand(
  root: string,
  mainTips: readonly string[],
  heavyGateImpl: (input: HeavyRemoteInput) => HeavyRemoteResult,
): Promise<LandRunResult> {
  const freezeRoot = join(root, 'freeze');
  const stateDir = join(root, 'state');
  const ledgerDir = join(root, 'ledger');
  const repoDir = join(root, 'repo');
  mkdirSync(freezeRoot, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });

  const savedStateDir = process.env.ELANOUS_STATE_DIR;
  const savedTrack = process.env.ELANOUS_TRACK;
  const savedTrainRunner = process.env.ELANOUS_TRAIN_RUNNER;
  const savedLedger = process.env.RESOURCE_FACTS_LEDGER;
  const savedPolicy = process.env.RESOURCE_FACTS_POLICY;
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.RESOURCE_FACTS_LEDGER = join(ledgerDir, 'events.jsonl');
  process.env.RESOURCE_FACTS_POLICY = join(ledgerDir, 'absent-policy.json');
  delete process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_TRAIN_RUNNER;

  try {
    recordWorldEvents([{
      event: 'world-actor',
      at: '2026-12-30T00:00:00.000Z',
      by: 'loop:guardian',
      actor: {
        id: 'host:msb1',
        kind: 'host',
        mode: 'owner',
        registered: true,
        host: 'msb1',
        owner: 'RES',
        meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' },
      },
    }], process.env.RESOURCE_FACTS_LEDGER);
    resetResourceFactsCache();
    resetEffectiveInstanceRoot();

    const measured: string[] = [];
    const lines: string[] = [];
    const remoteGitHeads: string[] = [];
    let merges = 0;
    let mainTipRead = 0;

    const deps: PrLandDeps = {
      prodFreezeRoot: freezeRoot,
      sleep: async () => {},
      currentBranch: () => 'feat/guard',
      resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
      run: (command, args) => {
        if (command === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${OLD_MAIN}\trefs/heads/main\n` };
        if (command === 'gh' && args[0] === 'pr' && args[1] === 'view' && args[args.indexOf('--json') + 1] === 'url') {
          return { ok: true, out: JSON.stringify({ url: PR_URL }) };
        }
        if (command === 'gh' && args[0] === 'api' && String(args[1] ?? '').includes('/pulls/')) {
          return { ok: true, out: 'example/repo\n' };
        }
        if (command === 'gh' && args[0] === 'api') {
          return { ok: true, out: mainTips[Math.min(mainTipRead++, mainTips.length - 1)] ?? OLD_MAIN };
        }
        if (command === 'git' && args[0] === 'remote') {
          return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
        }
        if (command === 'git' && args[0] === 'rev-parse') {
          return {
            ok: true,
            out: args[1] === 'HEAD'
              ? HEAD
              : args[2] === `${MERGE_OID}^1` || args[2] === 'origin/main'
                ? OLD_MAIN
                : repoDir,
          };
        }
        if (command === 'gh' && args.some((arg) => arg.includes('mergeCommit'))) {
          return { ok: true, out: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: MERGE_OID } }) };
        }
        if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') {
          return { ok: true, out: 'src/cli/x.ts\n' };
        }
        if (command === 'gh' && args.includes('--json') && args.some((arg) => arg.includes('headRefOid'))) {
          return {
            ok: true,
            out: JSON.stringify({
              headRefOid: HEAD,
              headRefName: 'feat/guard',
              headRepository: { name: 'repo' },
              headRepositoryOwner: { login: 'example' },
              baseRefName: 'main',
              state: 'OPEN',
              isDraft: false,
              url: PR_URL,
            }),
          };
        }
        if (command === 'gh' && args.includes('--json') && args.some((arg) => arg.includes('baseRefName'))
          && args[args.indexOf('--json') + 1] === 'baseRefName,url') {
          return { ok: true, out: JSON.stringify({ baseRefName: 'main', url: PR_URL }) };
        }
        if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
        return { ok: true, out: '' };
      },
      listOpenPrs: () => [],
      queryRunningRuns: () => { throw new Error('observation unavailable'); },
      runTypecheckGate: () => { throw new Error('local tsc ran'); },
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
      runHeavyRemote: (input) => {
        measured.push(input.main);
        return heavyGateImpl(input);
      },
      runRemoteGit: (input) => {
        remoteGitHeads.push(input.head);
        return { ok: true, resultHead: input.head, host: input.host };
      },
      out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
      manager: {
        findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
        upsertPr: () => ({ ok: true, url: PR_URL, reused: true }),
        mergePrOutcome: () => { merges += 1; return { ok: true, kind: 'merged' }; },
      } as unknown as PrLandDeps['manager'],
    };

    const code = await runPrLand({
      pr: PR_NUM,
      base: 'main',
      expectedHead: HEAD,
      heavyRemote: true,
      body: 'Human-requested atomic PR landing.',
    }, deps);
    return { code, measured, merges, lines, remoteGitHeads };
  } finally {
    if (savedStateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedStateDir;
    if (savedTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = savedTrack;
    if (savedTrainRunner === undefined) delete process.env.ELANOUS_TRAIN_RUNNER; else process.env.ELANOUS_TRAIN_RUNNER = savedTrainRunner;
    if (savedLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = savedLedger;
    if (savedPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = savedPolicy;
    resetResourceFactsCache();
    resetEffectiveInstanceRoot();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Heavy remote remeasures when main moves after first premerge stability check',
    async run(ctx) {
      // C1 + E1: main moves from OLD_MAIN to NEW_MAIN after the first premerge stability check;
      // heavy remote remeasures on NEW_MAIN, pinned PR head stays intact, and merge succeeds once.
      const pass = await runScenarioLand(
        join(ctx.universeRoot, 'pass-after-move'),
        [OLD_MAIN, OLD_MAIN, NEW_MAIN, NEW_MAIN, NEW_MAIN],
        (input) => ({ ok: true, source: 'remote', elapsedMs: 0, evidencePath: `${input.pr}.json`, host: 'msb1' }),
      );
      ctx.recorder.event('heavy-remote-remeasure-pass', {
        code: pass.code,
        measured: pass.measured,
        merges: pass.merges,
        remoteGitHeads: pass.remoteGitHeads,
      });

      if (pass.code !== 0) {
        return simWorldFailure(`expected exit 0 after moved-main remeasure, got ${pass.code}: ${pass.lines.join(' | ')}`);
      }
      if (pass.measured.length !== 2 || pass.measured[0] !== OLD_MAIN || pass.measured[1] !== NEW_MAIN) {
        return simWorldFailure(`expected heavy remote to measure [OLD_MAIN, NEW_MAIN], got ${JSON.stringify(pass.measured)}`);
      }
      if (pass.merges !== 1) {
        return simWorldFailure(`expected exactly 1 merge after remeasure, got ${pass.merges}`);
      }
      if (pass.remoteGitHeads.length !== 1 || pass.remoteGitHeads[0] !== HEAD) {
        return simWorldFailure(`expected pinned PR head ${HEAD} intact, got ${JSON.stringify(pass.remoteGitHeads)}`);
      }

      // U1: when main moves after the first premerge stability check and the remeasurement fails, merge must fail closed.
      const fail = await runScenarioLand(
        join(ctx.universeRoot, 'fail-closed-on-remeasure-error'),
        [OLD_MAIN, OLD_MAIN, NEW_MAIN, NEW_MAIN],
        (input) => input.main === OLD_MAIN
          ? { ok: true, source: 'remote', elapsedMs: 0, evidencePath: `${input.pr}.json`, host: 'msb1' }
          : { ok: false, source: 'unmeasured', reason: 'gate-rc-19', elapsedMs: 1, evidencePath: `${input.pr}.json` },
      );
      ctx.recorder.event('heavy-remote-remeasure-fail-closed', {
        code: fail.code,
        measured: fail.measured,
        merges: fail.merges,
      });
      if (fail.code !== 1 || fail.merges !== 0) {
        return simWorldFailure(`expected fail-closed exit 1 and 0 merges when remeasure fails, got code=${fail.code} merges=${fail.merges}`);
      }
      if (fail.measured.length !== 2 || fail.measured[0] !== OLD_MAIN || fail.measured[1] !== NEW_MAIN) {
        return simWorldFailure(`expected fail-closed case to attempt [OLD_MAIN, NEW_MAIN], got ${JSON.stringify(fail.measured)}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: pass.measured.length + fail.measured.length });
      return { ok: true };
    },
  },
];
