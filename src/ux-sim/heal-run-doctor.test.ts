import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

// The graph runs as shipped: only its own text may name our commands (#56222). The first look asks for a deeper one.
const graph = join(import.meta.dir, '../../graphs/heal/heal-loop.yaml');
const said = (outcome: string, exitCode = 0) => ({ stdout: JSON.stringify({ outcome, ...(outcome === 'fail' ? { class: 'pod-died' } : {}) }), stderr: '', exitCode });
async function heal(runId: string, deeper: (call: number) => ReturnType<typeof said>) {
  const root = mkdtempSync(join(tmpdir(), 'heal-doctor-')); roots.push(root);
  let calls = 0, looks = 0;
  const result = await runGraph(graph, { madeByUs: true, runId, deps: { root, runBash: async (command) => {
    if (command.includes('observe-deeper')) return deeper(++calls);
    if (command.includes('triage')) return said(++looks === 1 ? 'needs-deeper-observation' : 'exhausted');
    return said('ok');
  } } });
  return { calls, result };
}

test('heal observation failure is classified and retried before any human approval', async () => {
  const { calls, result } = await heal('heal-doctor-retry', call => call === 1 ? said('fail', 1) : said('ok'));
  expect(calls).toBe(2);
  expect(result.path).toEqual(['collect', 'triage', 'observe-deeper', 'observe-deeper-doctor', 'observe-deeper-retry', 'triage', 'failed']);
  expect(result.status).toBe('failed');
});

test('a recoverable observer failure is retried at most once and closes failed on another error', async () => {
  const { calls, result } = await heal('heal-doctor-limit', () => said('fail', 1));
  expect(calls).toBe(2);
  expect(result.path).toEqual(['collect', 'triage', 'observe-deeper', 'observe-deeper-doctor', 'observe-deeper-retry', 'failed']);
  expect(result.status).toBe('failed');
  expect(result.pending).toBeUndefined();
});
