import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWorkflowViaGraphToCompletion } from '../../graph-unify/wf-graph-native.js';
import { validateWorkflow } from '../../workflow-runtime/schema.js';
import { listTemplateCatalog } from './workflow-templates.js';

describe('find-the-cause template', () => {
  test('appears in the real catalog with cause, counter-evidence, and missing-evidence instructions', () => {
    const entry = listTemplateCatalog().find((item) => item.id === 'find-the-cause');
    expect(entry?.title).toBe('Find the cause from three papers');
    expect(entry?.description).toBe(
      'One likely cause with quoted support from >=2 papers, counter-evidence beneath it, or missing evidence',
    );
    const workflow = parse(entry!.yaml);
    expect(workflow.nodes[0].manualTrigger).toBeDefined();
    expect(workflow.nodes.map((node: { id: string }) => node.id)).toEqual(['input', 'fields', 'analyze']);
    const prompt = workflow.nodes[2].prompt as string;
    expect(prompt).toContain('quoted passages from at least two of the three papers');
    expect(prompt).toContain('Against the cause:');
    expect(prompt).toContain('do NOT name a cause');
    expect(prompt).toContain('Missing evidence:');
  });

  test('an empty extraction response fails the run without starting analyze', async () => {
    const entry = listTemplateCatalog().find((item) => item.id === 'find-the-cause')!;
    const validated = validateWorkflow(parse(entry.yaml));
    expect(validated.ok).toBe(true);
    const root = mkdtempSync(join(tmpdir(), 'find-cause-error-'));
    let calls = 0;
    try {
      const result = await runWorkflowViaGraphToCompletion(
        { workflow: validated.workflow!, arguments: 'question and papers', artifactsDir: root },
        {
          callLLM: async () => {
            calls++;
            return '';
          },
          runBash: async () => {
            throw new Error('unexpected external command');
          },
        },
      );
      expect(result.ok).toBe(false);
      expect(result.outputs.fields?.error).toBe('extract: response was not valid JSON object');
      expect(result.outputs.analyze).toBeUndefined();
      expect(calls).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each(['', ' \n\t'])('an empty analysis response %j fails rather than reporting success', async (emptyResponse) => {
    const entry = listTemplateCatalog().find((item) => item.id === 'find-the-cause')!;
    const validated = validateWorkflow(parse(entry.yaml));
    expect(validated.ok).toBe(true);
    const root = mkdtempSync(join(tmpdir(), 'find-cause-empty-analysis-'));
    let calls = 0;
    try {
      const result = await runWorkflowViaGraphToCompletion(
        { workflow: validated.workflow!, arguments: 'Question: Why?\nPaper 1: A\nPaper 2: B\nPaper 3: C', artifactsDir: root },
        {
          callLLM: async () => ++calls === 1
            ? JSON.stringify({ question: 'Why?', paper1: 'A', paper2: 'B', paper3: 'C' }) : emptyResponse,
          runBash: async () => { throw new Error('unexpected external command'); },
        },
      );
      expect(calls).toBe(2);
      expect(result.ok).toBe(false);
      expect(result.outputs.analyze?.error).toBe('prompt: response was empty');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('forwards the question and three papers to analyze', async () => {
    const entry = listTemplateCatalog().find((item) => item.id === 'find-the-cause')!;
    const validated = validateWorkflow(parse(entry.yaml));
    expect(validated.ok).toBe(true);
    const root = mkdtempSync(join(tmpdir(), 'find-cause-'));
    const prompts: string[] = [];
    const args = [
      'Question: Why did the pumps stall?',
      'Paper 1 (§2): Seal wear caused pressure drop.',
      'Paper 2 (§4): Worn seals preceded every stall; ambient heat was normal.',
      'Paper 3 (§1): Maintenance logs show seal replacement stopped stalls, though flow rate dipped briefly.',
    ].join('\n');
    try {
      const result = await runWorkflowViaGraphToCompletion(
        { workflow: validated.workflow!, arguments: args, artifactsDir: root },
        {
          callLLM: async ({ prompt }) => {
            prompts.push(prompt);
            if (prompts.length === 1) {
              return JSON.stringify({
                question: 'Why did the pumps stall?',
                paper1: 'Paper 1 (§2): Seal wear caused pressure drop.',
                paper2: 'Paper 2 (§4): Worn seals preceded every stall; ambient heat was normal.',
                paper3: 'Paper 3 (§1): Maintenance logs show seal replacement stopped stalls, though flow rate dipped briefly.',
              });
            }
            return 'Likely cause: Seal wear\nSupporting quotes:\n- Paper 1 (§2): "Seal wear caused pressure drop."\n- Paper 2 (§4): "Worn seals preceded every stall"\nAgainst the cause:\n- Paper 3 (§1): flow rate dipped briefly even after maintenance.';
          },
          runBash: async () => {
            throw new Error('unexpected external command');
          },
        },
      );
      expect(result.ok).toBe(true);
      expect(prompts).toHaveLength(2);
      expect(prompts[0]).toContain('Why did the pumps stall?');
      expect(prompts[1]).toContain('Paper 1 (§2): Seal wear caused pressure drop.');
      expect(prompts[1]).toContain('Paper 2 (§4): Worn seals preceded every stall');
      expect(prompts[1]).toContain('Paper 3 (§1): Maintenance logs show seal replacement stopped stalls');
      expect(result.outputs.analyze?.output).toContain('Likely cause: Seal wear');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
