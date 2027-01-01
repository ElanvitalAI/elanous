import { expect, test } from 'bun:test';
import { parseWorkflowYaml } from './parser.js';
import { runWorkflowViaGraphToCompletion } from '../graph-unify/wf-graph-native.js';
import type { WorkflowDeps } from './types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const yaml = `name: fields-test
description: Manual field test
nodes:
  - id: input
    manualTrigger:
      fields:
        question: { label: Question, required: true }
        sideA: { label: Side A, required: true }
        sideB: { label: Side B, required: true }
        facts: { label: Facts, required: false }
  - id: body
    prompt: "$ARGUMENTS"
    depends_on: [input]
`;

test('required manual fields are checked before a body, including dry run', async () => {
  const parsed = parseWorkflowYaml(yaml);
  expect(parsed.ok).toBe(true);
  if (!parsed.workflow) throw Error(JSON.stringify(parsed.issues));
  const root = mkdtempSync(join(tmpdir(), 'manual-fields-'));
  let calls = 0;
  const deps: WorkflowDeps = { async callLLM() { calls++; return 'answer'; }, async runBash() { throw Error('unexpected bash'); } };
  try {
    for (const [args, dryRun] of [[{ question: 'Q', sideA: 'A', sideB: '  ' }, false], [{ question: 'Q', sideA: '', sideB: 'B' }, true]] as const) {
      const result = await runWorkflowViaGraphToCompletion({ workflow: parsed.workflow, arguments: JSON.stringify(args), artifactsDir: root, dryRun }, deps);
      expect(result.ok).toBe(false);
      expect(result.outputs.input?.error).toContain(dryRun ? 'Side A' : 'Side B');
      expect(calls).toBe(0);
    }
    const valid = await runWorkflowViaGraphToCompletion({ workflow: parsed.workflow, arguments: JSON.stringify({ question: 'Q', sideA: 'A', sideB: 'B' }), artifactsDir: root }, deps);
    expect(valid.ok).toBe(true);
    expect(calls).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('manual fields reject malformed declarations', () => {
  const parsed = parseWorkflowYaml(yaml.replace('label: Side A, required: true', 'label: Side A, required: yes'));
  expect(parsed.ok).toBe(false);
  expect(JSON.stringify(parsed.issues)).toContain('sideA');
});
