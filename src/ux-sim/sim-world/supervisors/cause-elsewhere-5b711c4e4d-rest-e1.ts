// The existing gate and its consumers must keep their original contracts.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDaemonPortGate, scanDaemonPortSource } from '../../../../scripts/ci-daemon-port-gate.js';
import { runReleaseLandGate } from '../../../../scripts/release-build.js';
import { runHarnessPolicyGates } from '../../../self-implement/harness-policy-gates.js';
import { runSelfGateCli } from '../../../self-implement/gate-cli.js';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { assessRunningRuns } from '../../../self-implement/running-runs.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-5B711C4E4D-REST-E1',
  title: 'Daemon port consumers retain their gate behavior',
  async run(ctx) {
    const root = join(ctx.universeRoot, `port-${ctx.seed}-${ctx.engine}`);
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    const source = join(root, 'src', 'client.ts');
    const baseline = join(root, 'scripts', 'daemon-port-baseline.txt');
    const port = '314' + '15';
    writeFileSync(baseline, '# baseline\n');
    writeFileSync(source, `// ${port}\nexport const endpoint = 80;\n`);
    const quiet = { cwd: root, log: (_line: string) => {}, error: (_line: string) => {} };
    const otherGates = {
      'isolation-gate': () => 0, 'mock-module-restore-gate': () => 0,
      'model-hardcode-gate': () => 0, 'host-path-literal-gate': () => 0,
      'public-export-leak': () => 0, 'public-export-import': () => 0,
    };
    const harness = () => runHarnessPolicyGates({ cwd: root, changedFiles: ['src/other.ts'], gates: otherGates });
    const selfGate = () => runSelfGateCli(root, {}, {
      changedFiles: () => ({ files: ['src/other.ts'], baseRef: 'main' }),
      exists: (path) => path === 'test/other.test.ts',
      runCommand: () => ({ status: 0, stdout: '', stderr: '' }),
      runTests: () => ({ status: 0, stdout: '', stderr: '' }),
      runIsolationGate: () => 0, runMockModuleRestoreGate: () => 0,
      runModelHardcodeGate: () => 0, runHostPathLiteralGate: () => 0,
      runPolicyConstantsGate: () => 0, runAndroidGate: () => 0,
      runIosGate: () => 0, runPwaGate: () => 0,
    });
    const land = async () => {
      const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_TRACK', 'ELANOUS_TRAIN_RUNNER', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'] as const;
      const saved = keys.map(key => process.env[key]);
      const lines: string[] = [];
      process.env.ELANOUS_STATE_DIR = join(root, 'state');
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'events.jsonl');
      process.env.RESOURCE_FACTS_POLICY = join(root, 'absent-policy.json');
      delete process.env.ELANOUS_TRACK;
      delete process.env.ELANOUS_TRAIN_RUNNER;
      resetEffectiveInstanceRoot();
      resetResourceFactsCache();
      const deps: PrLandDeps = {
        prodFreezeRoot: root, hostName: () => 'msb1', currentBranch: () => 'feat/guard',
        resolveBase: () => 'origin/main', listUnfinishedRuns: () => [],
        queryRunningRuns: () => assessRunningRuns([], { refs: [], unreadable: [] }),
        runTypecheckGate: () => true, runIsolationGate: () => true,
        runMockModuleRestoreGate: () => true, runModelHardcodeGate: () => true,
        runPublicLeakGate: () => 0, runExportLeakCheck: () => ({ measured: true, hits: [] }),
        runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
        runTestInterferenceGate: async () => 0, runLandGlobalChecks: () => true,
        runAndroidGate: () => true, runPwaGate: () => true, runIosGate: () => true,
        listOpenPrs: () => [], isInteractive: () => false,
        out: { log: line => lines.push(line), error: line => lines.push(line) },
        run: (cmd, args) => {
          const joined = args.join(' ');
          if (cmd === 'git' && joined === 'remote') return { ok: true, out: 'origin\n' };
          if (cmd === 'git' && joined === 'config --get remote.origin.url') return { ok: true, out: 'git@github.com:example/repo.git\n' };
          if (cmd === 'git' && joined === 'rev-parse --verify --quiet refs/remotes/origin/main') return { ok: true, out: 'remote-sha\n' };
          if (cmd === 'git' && joined === 'rev-parse HEAD') return { ok: true, out: 'a'.repeat(40) };
          if (cmd === 'git' && joined.startsWith('diff --name-only')) return { ok: true, out: 'src/other.ts\n' };
          if (cmd === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
          return { ok: true, out: '' };
        },
        manager: {
          findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: 'https://github.com/example/repo/pull/1' }),
          upsertPr: () => ({ ok: true, url: 'https://github.com/example/repo/pull/1', reused: true }),
          mergePrOutcome: () => ({ ok: true, kind: 'merged' }),
        } as unknown as PrLandDeps['manager'],
      };
      try { await runPrLand({ cwd: root, body: 'Synthetic landing.' }, deps); return lines; }
      finally {
        keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
        resetEffectiveInstanceRoot();
        resetResourceFactsCache();
      }
    };
    const invocations: string[] = [];
    const release = () => runReleaseLandGate((args) => {
      invocations.push(args.join(' '));
      return { status: args[0] === 'build' ? 0 : runDaemonPortGate({ ...quiet, args: [] }) };
    });

    // C1: both consumers accept a clean tree; the release invokes the original CLI step.
    assert.equal((await harness()).passed, true);
    const landClean = await land();
    assert.ok(landClean.some(line => line.includes('daemon-port-gate') && line.includes('PASS')), landClean.join('\n'));
    const selfClean = selfGate();
    assert.ok(selfClean.lines.some(line => line.includes('[daemon-port-gate] PASS')), selfClean.lines.join('\n'));
    release();
    assert.equal(invocations.at(-1), 'run scripts/ci-daemon-port-gate.ts');

    // U1: the real source scanner sees an executable literal outside changedFiles.
    writeFileSync(source, `// ${port}\nexport const endpoint = ${port};\n`);
    const landRefused = await land();
    assert.ok(landRefused.some(line => line.includes('daemon-port-gate') && line.includes('blocked pr land')), landRefused.join('\n'));
    const selfRefused = selfGate();
    assert.equal(selfRefused.exitCode, 1);
    assert.ok(selfRefused.lines.some(line => line.includes('[daemon-port-gate] FAIL')), selfRefused.lines.join('\n'));
    const refused = await harness();
    assert.equal(refused.passed, false);
    assert.deepEqual(refused.failures.map(f => f.gate), ['daemon-port-gate']);
    assert.ok(refused.failures[0]?.lines.some(line => line.includes('src/client.ts: 0 → 1')));
    assert.throws(release, /release land gate failed: bun run scripts\/ci-daemon-port-gate\.ts \(status 1\)/);

    // E1: baseline update and comment/template scanning remain available to other callers.
    assert.deepEqual(scanDaemonPortSource(`// ${port}\nconst url = \`http://localhost:${port}\`;\n`), [
      { lineNumber: 2, line: `const url = \`http://localhost:${port}\`;` },
    ]);
    assert.equal(runDaemonPortGate({ ...quiet, args: ['--update'] }), 0);
    assert.ok(readFileSync(baseline, 'utf8').includes('1\tsrc/client.ts\n'));
    assert.equal(runDaemonPortGate({ ...quiet, args: [] }), 0);
    assert.equal(runDaemonPortGate({ ...quiet, args: ['--changed-files', 'src/client.ts'] }), 1);
    ctx.recorder.event('daemon-port.compatibility', { clean: 'pass', newLiteral: 'refused', updatedBaseline: 'pass' });
    return { ok: true };
  },
}];