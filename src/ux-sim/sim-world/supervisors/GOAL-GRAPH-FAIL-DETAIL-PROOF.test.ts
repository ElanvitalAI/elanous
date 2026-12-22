// GRAPH-FAIL-DETAIL-LOST: 12-22 every els update-all run ended «no-reason» while its wave file said «approved-desired-changed».
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runUpdateAllStep, type UpdateAllGraphPorts, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('a wave whose approved build was replaced ends with that cause on the run, not «no-reason»', async () => {
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'fail-detail-')); dirs.push(root);
  const wave = fileWaveIo(root), approved = 'a'.repeat(40), newer = 'b'.repeat(40);
  const ports: UpdateAllGraphPorts = {
    wave: { ...wave, pending: () => ({ id: 'request-1', target: approved, sender: 'OP', at: new Date().toISOString() }) } as UpdateAllGraphPorts['wave'],
    now: () => new Date(), runId: 'detail-1', input: { launch: 'tick', actor: 'OP' }, liveActor: () => null,
    rail: { open: () => ({ ok: true, id: 'sim' }), close: () => {} }, incidents: null,
    deps: sender => ({ sender, target: () => ({ desired: newer, installed: newer }), prepare: async () => {} }) as never,
  };
  const run = await runGraph(resolve(import.meta.dir, '../../../../graphs/triggers/els-update-all.yaml'), { runId: 'detail-1', quiet: true, deps: { root,
    runBash: async body => {
      const step = /update-all-graph-node\.ts" (\w+)/.exec(body)?.[1] as UpdateAllStep;
      return { stdout: JSON.stringify({ step, ...await runUpdateAllStep(step, ports) }) + '\n', stderr: '', exitCode: 0 };
    } } });
  expect(run.path).toEqual(['actor', 'install', 'report', 'failed']);
  expect(run.status).toBe('failed');
  expect(run.reason).toContain('approved-desired-changed');
  expect(run.reason).not.toContain('no-reason');
});
