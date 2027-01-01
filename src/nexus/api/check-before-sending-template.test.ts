import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWorkflowViaGraphToCompletion } from '../../graph-unify/wf-graph-native.js';
import { validateWorkflow } from '../../workflow-runtime/schema.js';
import { listTemplateCatalog } from './workflow-templates.js';

describe('check-before-sending template', () => {
  test('appears in the real catalog with review instructions and no automatic trigger', () => {
    const entry = listTemplateCatalog().find((item) => item.id === 'check-before-sending');
    expect(entry?.title).toBe('보내기 전에 하나씩 맞춰 보기');
    expect(entry?.description).toBe('Check a notice against its source and checklist before sending');
    const workflow = parse(entry!.yaml);
    expect(workflow.nodes[0].manualTrigger).toBeDefined();
    expect(workflow.nodes.map((node: { id: string }) => node.id)).toEqual(['input', 'fields', 'review']);
    const prompt = workflow.nodes[2].prompt as string;
    expect(prompt).toContain('quoted source passage');
    expect(prompt).toContain('mark missing or ambiguous evidence as open');
    expect(prompt).toContain('old and new values');
    expect(prompt).not.toContain('new: 5');
  });

  test('an empty extraction response fails the run without starting review', async () => {
    const entry = listTemplateCatalog().find((item) => item.id === 'check-before-sending')!;
    const validated = validateWorkflow(parse(entry.yaml));
    expect(validated.ok).toBe(true);
    const root = mkdtempSync(join(tmpdir(), 'check-paper-error-'));
    let calls = 0;
    try {
      const result = await runWorkflowViaGraphToCompletion({ workflow: validated.workflow!, arguments: 'notice', artifactsDir: root }, {
        callLLM: async () => { calls++; return ''; },
        runBash: async () => { throw new Error('unexpected external command'); },
      });
      expect(result.ok).toBe(false);
      expect(result.outputs.fields?.error).toBe('extract: response was not valid JSON object');
      expect(result.outputs.review).toBeUndefined();
      expect(calls).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('the shipped workflow forwards the extracted notice, source and items to review', async () => {
    const entry = listTemplateCatalog().find((item) => item.id === 'check-before-sending')!;
    const validated = validateWorkflow(parse(entry.yaml));
    expect(validated.ok).toBe(true);
    const root = mkdtempSync(join(tmpdir(), 'check-paper-'));
    const prompts: string[] = [];
    try {
      const result = await runWorkflowViaGraphToCompletion({
        workflow: validated.workflow!,
        arguments: 'Notice: fee 80; starts May 1. Plan section 2: fee 50; starts May 1. Checklist: fee, start, end, location, contact.',
        artifactsDir: root,
      }, {
        callLLM: async ({ prompt }) => {
          prompts.push(prompt);
          if (prompts.length === 1) return JSON.stringify({ notice: 'fee 80; starts May 1', plan: 'section 2: fee 50; starts May 1', items: ['fee', 'start', 'end', 'location', 'contact'] });
          return 'review response';
        },
        runBash: async () => { throw new Error('unexpected external command'); },
      });
      expect(result.ok).toBe(true);
      expect(prompts).toHaveLength(2);
      expect(prompts[0]).toContain('Checklist: fee, start, end, location, contact');
      expect(prompts[1]).toContain('Notice: fee 80; starts May 1. Plan section 2: fee 50; starts May 1. Checklist: fee, start, end, location, contact.');
      expect(prompts[1]).toContain('fee 80');
      expect(prompts[1]).toContain('section 2: fee 50');
      expect(prompts[1]).toContain('"items":["fee","start","end","location","contact"]');
      expect(prompts[1]).toContain('mark missing or ambiguous evidence as open');
      expect(prompts[1]).toContain('old and new values');
      expect(result.outputs.review?.output).toBe('review response');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
