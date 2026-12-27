import { afterEach, expect, test } from 'bun:test';
import { oldFormText } from '../graph-v2/graph-document.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test.each(['fail', 'error'] as const)('heal-loop closes an unclassified observe-deeper %s without asking for permission', async (outcome) => {
  const root = mkdtempSync(join(tmpdir(), 'ux-sim-heal-observe-failure-'));
  roots.push(root);
  const graphPath = join(import.meta.dir, '../../graphs/heal/heal-loop.yaml');
  const graphSource = oldFormText(readFileSync(graphPath, 'utf8'), graphPath).replace('entry_node: collect', 'entry_node: observe-deeper');
  let dispatched = 0;

  const result = await runGraph(graphPath, { madeByUs: true,
    runId: `observe-deeper-${outcome}`,
    // Original failure evidence must not be mistaken for the observer's failure.
    input: { context: { death: { kind: 'run-died', cls: 'pod-died', text: '' } } },
    graphSource,
    deps: {
      root,
      runBash: async (command) => {
        expect(command).toContain('observe-deeper');
        dispatched++;
        return { stdout: JSON.stringify({ outcome }), stderr: 'simulated deeper-observation failure', exitCode: 1 };
      },
    },
  });

  expect(dispatched).toBe(1);
  expect(result.status).toBe('failed');
  expect(result.path).toEqual(['observe-deeper', 'observe-deeper-doctor', 'failed']);
  expect(result.pending).toBeUndefined();
  const output = result.nodes.find(node => node.nodeId === 'observe-deeper-doctor')!.output;
  expect(typeof output).toBe('string');
  expect(JSON.parse(output as string)).toMatchObject({ outcome: 'needs-human', result: { reason: 'no-failure-evidence' } });
});
