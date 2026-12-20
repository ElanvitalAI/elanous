import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createBodyHandler } from '../../../graph-runner/body-handler.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { organAggregateHandler } from '../../../kit/elan-organ/aggregate.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

export const heteroUnionScenario = (id: string, cell?: string): SimWorldScenario => ({
  id,
  title: 'Codex, ACP, child verification and the organ captain compose one receipt',
  async run(ctx) {
    const callsForApproval = ['codex', 'claude-acp', 'child-harness', 'elanous'];
    await runComposition(join(ctx.universeRoot, 'hetero-union'), 'PASS');
    await runComposition(join(ctx.universeRoot, 'rejected'), 'FAIL');
    if (cell) await runComposition(join(ctx.universeRoot, 'veto'), 'PASS', 'FAIL');
    return { ok: true };

    async function runComposition(root: string, review: 'PASS' | 'FAIL', supervision: 'PASS' | 'FAIL' = 'PASS') {
      const workdir = join(root, 'work');
      mkdirSync(workdir, { recursive: true });
      const calls: string[] = [];
      const body = createBodyHandler({
        installed: () => true,
        doors: {
          mission: async req => {
            calls.push(req.body);
            if (cell) {
              const log = join(workdir, 'log');
              mkdirSync(log);
              writeFileSync(join(log, 'debug.log'), 'mission started');
              symlinkSync('debug.log', join(log, 'latest'));
              const sourceLog = join(workdir, 'src', 'log');
              mkdirSync(sourceLog, { recursive: true });
              writeFileSync(join(sourceLog, 'example.ts'), 'export const example = true;\n');
            }
            writeFileSync(join(workdir, 'result.ts'), 'export const value = 1;\n');
            writeFileSync(join(workdir, 'fixture.test.ts'), "import { expect, test } from 'bun:test';\nimport { value } from './result';\ntest('value', () => expect(value).toBe(1));\n");
            return { ended: 'ok', text: 'Implemented.' };
          },
          acp: async req => {
            calls.push(req.body);
            assert.ok(req.handoffIn);
            assert.ok(readFileSync(req.handoffIn, 'utf8').includes('result.ts'));
            return { ended: 'ok', text: review };
          },
          native: async req => {
            calls.push(req.body);
            assert.ok(req.handoffIn);
            assert.ok(readFileSync(req.handoffIn, 'utf8').includes('result.ts'));
            assert.ok(req.goal.includes('"body":"claude-acp","verdict":"PASS"'));
            assert.ok(req.goal.includes('"body":"child-harness","verdict":"PASS"'));
            return { ended: 'ok', text: supervision };
          },
          'fleet-child-harness': async req => {
            calls.push(req.body);
            assert.ok(req.handoffIn);
            assert.equal(req.focusedTest, 'fixture.test.ts');
            const host: ChildHarnessHost = {
              git: () => { throw new Error('plain child must not use git'); },
              rssBytes: () => null,
              start(argv) {
                const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
                child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => false;
                const graph = argv[argv.indexOf('run') + 1]!;
                const input = JSON.parse(argv[argv.indexOf('--input') + 1]!);
                void runGraph(graph, { input, deps: { root }, quiet: true }).then(state => {
                  child.stdout.emit('data', Buffer.from(`${JSON.stringify(state)}\n`));
                  child.emit('close', 0);
                }).catch(error => {
                  child.stderr.emit('data', Buffer.from(String(error)));
                  child.emit('close', 1);
                });
                return child as unknown as ChildProcess;
              },
            };
            const stateRoot = join(root, 'child-state');
            const contract = resolveElanWorkdirContract({
              ...currentElanWorkdirFacts({ run: 'hetero-union', repo: workdir, universe: 'test' }), stateRoot, configDir: stateRoot,
            }, loadElanWorkdirPolicy());
            const driver = createChildHarnessFleetDriver(host, { afterDone: null });
            const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
            const { ref } = await driver.spawn({ goal: req.focusedTest, owner: 'sim', params: {
              repo: workdir, workdir: contract, deliverable: 'document', completion: 'focused-test',
              handoffIn: req.handoffIn, handoffRef: req.handoffRef,
            } }, policy, () => {});
            await driver.cleanup!(ref, policy);
            const end = driver.end(ref);
            assert.equal(end?.state, 'done', end?.reason);
            assert.ok(driver.handoff(ref));
            return { ended: 'ok', text: 'PASS' };
          },
        },
      });
      const graph = resolve(import.meta.dir, '../../../../graphs/work/hetero-union.yaml');
      const receiptLedger = join(root, 'receipt.jsonl');
      const result = await runGraph(graph, {
        input: { ask: 'Add the result module', context: { ...(cell ? { cell } : {}), workdir, focused_test: 'fixture.test.ts', receipt_ledger: receiptLedger } },
        deps: { root, inProcessHandlers: { body, 'organ-aggregate': organAggregateHandler } }, quiet: true,
      });
      if (review === 'FAIL') {
        assert.deepEqual(result.path, ['make', 'review', 'failed']);
        assert.deepEqual(calls, callsForApproval.slice(0, 2));
        assert.equal(existsSync(receiptLedger), false);
        ctx.recorder.event('hetero.review-rejected', { calls, path: result.path });
        return;
      }
      if (supervision === 'FAIL') {
        assert.deepEqual(result.path, ['make', 'review', 'verify', 'supervise', 'failed']);
        assert.deepEqual(calls, callsForApproval);
        assert.equal(existsSync(receiptLedger), false);
        ctx.recorder.event('hetero.supervision-rejected', { cell, path: result.path });
        return;
      }
      assert.equal(result.status, 'done');
      assert.deepEqual(result.path, ['make', 'review', 'verify', 'supervise', 'aggregate', 'receipt', 'done']);
      assert.deepEqual(calls, callsForApproval);
      const rows = readFileSync(receiptLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, 'PASS');
      if (cell) {
        const details = rows[0].details;
        assert.equal(details.cell, cell);
        assert.ok(details.make.artifacts.includes('src/log/example.ts'));
        assert.equal(details.make.artifacts.some((file: string) => file.startsWith('log/')), false);
        assert.ok(result.runId);
        assert.equal(details.runId, result.runId);
        assert.equal(details.make.runId, result.runId);
        assert.equal(details.review.body, calls[1]);
        assert.equal(details.verify.body, calls[2]);
        assert.ok(details.make.handoff);
        assert.equal(details.review.handoff, details.make.handoff);
        assert.equal(details.verify.handoff, details.make.handoff);
        assert.equal(details.supervise.handoff, details.make.handoff);
        ctx.recorder.event('hetero.cell-receipt', { cell, runId: details.runId, synthetic: true });
      }
      assert.equal(rows[0].details.make.body, 'codex');
      assert.equal(rows[0].details.review.verdict, 'PASS');
      assert.equal(rows[0].details.verify.verdict, 'PASS');
      assert.equal(rows[0].details.supervise.body, 'elanous');
      assert.equal(rows[0].details.supervise.verdict, 'PASS');
      assert.deepEqual(result.unitCalls?.map(({ node, unit, exit }) => ({ node, unit, exit })), [{ node: 'aggregate', unit: 'aggregate', exit: 'done' }]);
      ctx.recorder.event('hetero.union', { calls, path: result.path, status: result.status });
    }
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [heteroUnionScenario('HETERO-M3-COMPOSITION-1')];
