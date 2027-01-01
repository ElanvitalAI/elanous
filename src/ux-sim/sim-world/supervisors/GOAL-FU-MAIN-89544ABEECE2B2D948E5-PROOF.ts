// 칸: FU-MAIN-89544ABEECE2B2D948E5 · SCENE-AUTHOR-6F9779EE94540ABD617120C0
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { readGraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { runGateFileReceiptAuditNode } from '../../../../scripts/release-loop/gate-file-receipt-audit-node.js';
import { gateFileReceiptIdentityFromClosure, gateFileReceiptKey, type GateFileReceipt } from '../../../../scripts/release-loop/gate-file-receipts.js';
import { runGateImageRepairNode } from '../../../../scripts/release-loop/gate-image-repair-node.js';
import type { GateRunner } from '../../../../scripts/release-loop/gate-node.js';
import { writeReleaseGraphFixture } from '../../../../test/helpers/release-graph-fixture.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const GATE_TRIAGE_TIMEOUT_MS = 60_000;
const GATE_TRIAGE_MAX_BUFFER = 1_048_576;

export function runGateTriageProcess(root: string, env: NodeJS.ProcessEnv = process.env): { exitCode: number; stdout: string; stderr: string } {
  const child = spawnSync('bun', ['scripts/release-loop/gate-triage-node.ts'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root, env) },
    timeout: GATE_TRIAGE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: GATE_TRIAGE_MAX_BUFFER,
  });
  return { exitCode: child.error || child.status === null ? 1 : child.status, stdout: child.stdout ?? '', stderr: child.stderr ?? '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-89544ABEECE2B2D948E5-PROOF',
  title: 'Receipt audit retries Pod and image repair forwards its base-image probe',
  async run(ctx) {
    const root = join(ctx.universeRoot, `release-fixture-${ctx.engine}-${ctx.seed}`);
    const commit = 'e'.repeat(40);
    const imageDigest = 'sha256:' + 'a'.repeat(64);
    const testFile = 'src/release/receipt-audit-pod.test.ts';
    const testSource = 'test("pod receipt", () => expect(true).toBe(true));\n';
    const closureTree = { files: [testFile], preload: [], read: (path: string) => path === testFile ? testSource : undefined };
    const identity = gateFileReceiptIdentityFromClosure(closureTree, testFile, imageDigest)!;
    const closureDigest = createHash('sha256').update(JSON.stringify(identity.closureFiles.map(path => [path, identity.contentHashes[path]]))).digest('hex');
    let podReceipt: (GateFileReceipt & { recordSha256: string }) | undefined;
    const executors: unknown[] = [];
    const outcomes: string[] = [];
    const coverage: number[] = [];
    let visits = 0;
    const graphDir = join(root, 'graphs', 'release');
    const graphPath = join(graphDir, 'release-loop.yaml');
    const productionGraph = readFileSync(join(repo, 'graphs/release/release-loop.yaml'), 'utf8');
    const edge = 'from: gate, on: outcome, map: { ok: cloud-leave-ok, waived: receipt-audit, fail: cloud-leave-fail, error: cloud-leave-error }';
    ok(productionGraph.includes(edge));
    writeReleaseGraphFixture(graphPath, productionGraph.replace(edge, 'from: gate, on: outcome, map: { ok: cloud-leave-ok, fail: cloud-leave-fail, error: receipt-audit }'));
    copyFileSync(join(repo, 'graphs/release/recipes.yaml'), join(graphDir, 'recipes.yaml'));
    const runBash: NonNullable<GraphRunOptions['deps']>['runBash'] = async (body, opts) => {
      if (body.includes('version-node.ts release --no-prebuild --json') || body.includes('version-node.ts release --json'))
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', commit }), stderr: '' };
      if (body.includes('gate-node.ts --json')) {
        visits++;
        const context = readGraphContext(opts.env!);
        executors.push(context.input.gateExecutor);
        if (visits === 1) return { exitCode: 2, stdout: JSON.stringify({ outcome: 'error', commit, introduced: [], stalledEnv: [], error: 'failure attribution incomplete' }), stderr: '' };
        equal(context.input.gateExecutor, 'pod');
        podReceipt = { file: testFile, closureFiles: [...identity.closureFiles], closureDigest, imageDigest,
          key: gateFileReceiptKey(identity)!, sourceHead40: commit, outcome: 'pass',
          evidence: { producer: 'simulated-pod-gate', runId: context.runId }, recordSha256: 'b'.repeat(64) };
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', commit, introduced: [], stalledEnv: [] }), stderr: '' };
      }
      if (body.includes('gate-file-receipt-audit-node.ts')) {
        const { result, exitCode } = runGateFileReceiptAuditNode(readGraphContext(opts.env!), {
          repo, roots: { instance: root, ledger: root }, testsAtCommit: () => [testFile], closureTree: () => closureTree,
          pinnedImage: () => imageDigest, readReceipt: (_root, key) => key === podReceipt?.key ? podReceipt : null,
          finish: (_node, _version, value) => value.outcome === 'ok' ? 0 : value.outcome === 'fail' ? 1 : 2,
        });
        outcomes.push(result.outcome); coverage.push(result.measurement.coveredFiles);
        return { exitCode, stdout: JSON.stringify(result), stderr: '' };
      }
      if (body.includes('gate-triage-node.ts')) {
        return runGateTriageProcess(root, { ...process.env, ...opts.env });
      }
      return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok' }), stderr: '' };
    };
    const pending = await runGraph(graphPath, { madeByUs: true, runId: 'sim-audit', input: {
      version: '0.3.7', previousVersion: '0.3.6', gateExecutor: 'host', gatePodPool: 'pool-aws2@aws2:1', gateImagePin: 'cut-commit',
    }, deps: { root, runBash } });
    equal(pending.status, 'awaiting-approval');
    equal(pending.pending?.nodeId, 'approve-win-signed-upload');
    decideGraphApproval(pending.graphId, pending.runId, 'approved', 'OP', root);
    const state = await runGraph(graphPath, { resumeRunId: pending.runId, deps: { root, runBash } });
    equal(visits, 2); deepStrictEqual(executors, ['host', 'pod']);
    deepStrictEqual(outcomes, ['fail', 'ok']); deepStrictEqual(coverage, [0, 1]);
    deepStrictEqual(state.path.filter(id => ['gate', 'receipt-audit', 'residual-run', 'receipt-audit-recheck'].includes(id)), ['gate', 'receipt-audit', 'residual-run', 'receipt-audit-recheck']);
    equal(state.status, 'done');
    ctx.recorder.event('receipt-audit', { visits, executors, outcomes, coverage, status: state.status });

    const runId = `sim-image-repair-${ctx.engine}-${ctx.seed}`;
    const cut = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
    const digest = 'sha256:' + '9'.repeat(64);
    const pool = 'pool-msb1@msb1:1';
    const probes: unknown[] = [];
    const runner = { async localCommand(cmd: string, args: string[], cwd: string) {
      if (cmd === 'git' && (args[0] === 'clone' || args[0] === 'checkout')) return { rc: 0, output: '' };
      const child = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
      return { rc: child.status ?? 2, output: `${child.stdout ?? ''}${child.stderr ?? ''}` };
    } } as unknown as GateRunner;
    let ready = false;
    const previousConfig = process.env.ELANOUS_CONFIG_DIR;
    const previousState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_CONFIG_DIR = join(root, 'image');
    process.env.ELANOUS_STATE_DIR = join(root, 'image');
    try {
    const repaired = await runGateImageRepairNode({ graphId: pending.graphId, runId,
      input: { version: '0.3.6', previousVersion: '0.3.5', gateExecutor: 'pod', gatePodPool: pool },
      nodeInput: { runId, version: '0.3.6', commit: cut, pool, failureCode: 'pod-gate-missing-cut-image-pin' },
      outputs: { 'cut-branch': { commit: cut }, 'gate-triage': { commit: cut, classification: 'unmeasured', introduced: [] } },
    }, { instanceRoot: join(root, 'image'), runner,
      imageProbe: (_pool, current) => current === cut && ready ? digest : null,
      baseImageProbe: (...args) => { probes.push(args); return null; },
      syncImages: async members => { ready = true; return new Map(members.map(member => [member.context, { ok: true, action: 'built', detail: 'simulated', ms: 1 }])); },
    });
    deepStrictEqual(probes, [['pool-msb1@msb1:1', cut, digest]]);
    deepStrictEqual([repaired.outcome, repaired.verdict, repaired.commit, repaired.imagePin, repaired.imagePinRunId, repaired.imagePinDigest], ['ok', 'pass', cut, 'cut-commit', runId, digest]);
    ctx.recorder.event('image-repair', { probes, outcome: repaired.outcome, runId: repaired.imagePinRunId, digest: repaired.imagePinDigest });
    } finally {
      if (previousConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR; else process.env.ELANOUS_CONFIG_DIR = previousConfig;
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
    }
    return { ok: true };
  },
}];
