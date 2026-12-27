import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('heal observation failure is classified and retried before any human approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-doctor-')); roots.push(root);
  let calls = 0;
  const result = await runGraph(join(import.meta.dir, '../../graphs/heal/heal-loop.yaml'), {
    madeByUs: true, runId: 'heal-doctor-retry', graphSource: (await Bun.file(join(import.meta.dir, '../../graphs/heal/heal-loop.yaml')).text()).replace('entry_node: collect', 'entry_node: observe-deeper'),
    deps: { root, runBash: async (command) => {
      if (command.includes('observe-deeper')) return ++calls === 1
        ? { stdout: JSON.stringify({ outcome: 'fail', class: 'pod-died' }), stderr: '', exitCode: 1 }
        : { stdout: JSON.stringify({ outcome: 'ok' }), stderr: '', exitCode: 0 };
      return { stdout: JSON.stringify({ outcome: 'exhausted' }), stderr: '', exitCode: 0 };
    } },
  });
  expect(calls).toBe(2);
  expect(result.path).toEqual(['observe-deeper', 'observe-deeper-doctor', 'observe-deeper-retry', 'triage', 'failed']);
  expect(result.status).toBe('failed');
});

test('a recoverable observer failure is retried at most once and closes failed on another error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-doctor-limit-')); roots.push(root);
  let calls = 0;
  const path = join(import.meta.dir, '../../graphs/heal/heal-loop.yaml');
  const result = await runGraph(path, {
    madeByUs: true, runId: 'heal-doctor-limit', graphSource: (await Bun.file(path).text()).replace('entry_node: collect', 'entry_node: observe-deeper'),
    deps: { root, runBash: async () => {
      calls++;
      return { stdout: JSON.stringify({ outcome: 'fail', class: 'pod-died' }), stderr: '', exitCode: 1 };
    } },
  });
  expect(calls).toBe(2);
  expect(result.path).toEqual(['observe-deeper', 'observe-deeper-doctor', 'observe-deeper-retry', 'failed']);
  expect(result.status).toBe('failed');
  expect(result.pending).toBeUndefined();
});
