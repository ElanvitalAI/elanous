import { describe, expect, test } from 'bun:test';
import {
  executeLlmNodeContract,
  renderPromptTemplate,
  validateLlmNodeContract,
} from './llm-node-contract.js';
import { createBoundedLlmToolRuntime } from './llm-node-tool.js';

describe('GRAPH-LLM-NODE-CONTRACTS: declaration validation & core node execution', () => {
  test('validates prompt, roleLlm, domainPacks, memoryScopes, choices, outputSchema, and agent tool bounds', () => {
    const validStructured = validateLlmNodeContract({
      kind: 'structured',
      prompt: 'Analyze {{subject}} carefully.',
      roleLlm: 'planner',
      domainPacks: ['release-ops', 'security-core'],
      memoryScopes: ['instance', 'template'],
      maxRetries: 2, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS test fixture
      outputSchema: {
        type: 'object',
        required: ['verdict'],
        additionalProperties: false,
        properties: { verdict: { type: 'string' } },
      },
    });
    expect(validStructured.ok).toBe(true);

    const invalid = validateLlmNodeContract({
      kind: 'classify',
      prompt: '',
      roleLlm: 'BAD ROLE',
      domainPacks: ['../escape'],
      memoryScopes: ['unknown-scope'],
      maxRetries: 9, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS over-cap test fixture
      choices: ['only-one'],
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.some((e) => e.includes('prompt'))).toBe(true);
      expect(invalid.errors.some((e) => e.includes('roleLlm'))).toBe(true);
      expect(invalid.errors.some((e) => e.includes('domainPack'))).toBe(true);
      expect(invalid.errors.some((e) => e.includes('memoryScope'))).toBe(true);
      expect(invalid.errors.some((e) => e.includes('maxRetries'))).toBe(true);
      expect(invalid.errors.some((e) => e.includes('at least two declared choices'))).toBe(true);
    }

    const reservedChoice = validateLlmNodeContract({
      kind: 'decide',
      prompt: 'Choose next route',
      roleLlm: 'decider',
      choices: ['retry', 'fail'],
    });
    expect(reservedChoice.ok).toBe(false);
  });

  test('structured node retries finite times on schema violation and closes on fail edge when exhausted', async () => {
    const validated = validateLlmNodeContract({
      kind: 'structured',
      prompt: 'Evaluate PR {{pr}}',
      roleLlm: 'reviewer',
      domainPacks: ['code-review'],
      memoryScopes: ['instance'],
      maxRetries: 1, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS single-retry test fixture
      outputSchema: {
        type: 'object',
        required: ['status', 'score'],
        additionalProperties: false,
        properties: {
          status: { enum: ['pass', 'warn', 'fail'] },
          score: { type: 'integer' },
        },
      },
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error('expected valid contract');

    // Attempt 1 invalid schema -> attempt 2 valid schema recovers cleanly.
    const seenPrompts: string[] = [];
    const recovered = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { pr: 42 },
      invokeLlm: async (req) => {
        seenPrompts.push(req.prompt);
        if (req.attempt === 1) return { json: { status: 'invalid-enum' } };
        expect(req.previousErrors).not.toEqual([]);
        return { json: { status: 'pass', score: 95 } };
      },
    });
    expect(seenPrompts).toEqual(['Evaluate PR 42', 'Evaluate PR 42']);
    expect(recovered).toEqual({
      ok: true,
      outcome: 'ok',
      data: { status: 'pass', score: 95 },
      attempts: 2, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS expected attempt count (1 initial + 1 retry)
    });

    // Exhausting retries closes cleanly on outcome='fail'.
    const exhausted = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { pr: 43 },
      invokeLlm: async () => ({ text: 'not-json-at-all' }),
    });
    expect(exhausted.ok).toBe(false);
    if (!exhausted.ok) {
      expect(exhausted.outcome).toBe('fail');
      expect(exhausted.reason).toBe('schema-validation-exhausted');
      expect(exhausted.attempts).toBe(2);
    }
  });

  test('classify and decide nodes map declared choices to outcomes and reject undeclared choices', async () => {
    const validated = validateLlmNodeContract({
      kind: 'decide',
      prompt: 'Route failure: {{kind}}',
      roleLlm: 'router',
      choices: ['retry-gate', 'escalate-op', 'skip-step'],
      maxRetries: 1, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS single-retry test fixture
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error('expected valid contract');

    const routed = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { kind: 'flake' },
      invokeLlm: async (req) =>
        req.attempt === 1
          ? { json: { choice: 'hallucinated-branch' } }
          : { json: { choice: 'retry-gate', rationale: 'transient infra flake' } },
    });
    expect(routed).toEqual({
      ok: true,
      outcome: 'retry-gate',
      data: { choice: 'retry-gate', rationale: 'transient infra flake' },
      attempts: 2, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS expected attempt count (1 initial + 1 retry)
    });

    const failed = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { kind: 'unknown' },
      invokeLlm: async () => ({ text: 'always-wrong' }),
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.outcome).toBe('fail');
      expect(failed.reason).toBe('invalid-choice-exhausted');
    }
  });

  test('agent node enforces allowedTools and maxToolCalls cap, closing refusals on fail edge', async () => {
    const validated = validateLlmNodeContract({
      kind: 'agent',
      prompt: 'Investigate {{target}}',
      roleLlm: 'investigator',
      allowedTools: ['read_file', 'grep_search'],
      maxToolCalls: 2, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS tool-budget test fixture
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error('expected valid contract');

    // Allowed tool execution completes cleanly within cap.
    const okResult = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { target: 'auth.ts' },
      toolExecutor: async (tool, args) => ({ tool, echoed: args }),
      invokeLlm: async (req) => {
        if (req.attempt === 1) {
          return { toolCalls: [{ tool: 'read_file', args: { path: 'auth.ts' } }] };
        }
        return { json: { done: true, seen: req.toolResults?.length ?? 0 } };
      },
    });
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.outcome).toBe('ok');
      expect(okResult.data).toEqual({ done: true, seen: 1 });
      expect(okResult.toolTrace).toHaveLength(1);
    }

    // Disallowed tool call fails closed onto fail edge.
    const disallowed = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { target: 'auth.ts' },
      toolExecutor: async () => 'should-not-run',
      invokeLlm: async () => ({ toolCalls: [{ tool: 'run_shell', args: { cmd: 'rm -rf /' } }] }),
    });
    expect(disallowed.ok).toBe(false);
    if (!disallowed.ok) {
      expect(disallowed.outcome).toBe('fail');
      expect(disallowed.reason).toBe('tool-not-allowed');
    }

    // Exceeding maxToolCalls fails closed onto fail edge.
    const overBudget = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { target: 'auth.ts' },
      toolExecutor: async (tool) => ({ ok: tool }),
      invokeLlm: async () => ({
        toolCalls: [
          { tool: 'read_file', args: { path: 'a.ts' } },
          { tool: 'grep_search', args: { q: 'foo' } },
          { tool: 'read_file', args: { path: 'b.ts' } },
        ],
      }),
    });
    expect(overBudget.ok).toBe(false);
    if (!overBudget.ok) {
      expect(overBudget.outcome).toBe('fail');
      expect(overBudget.reason).toBe('tool-budget-exceeded');
    }

    // Direct runtime check + template missing-variable fail-closed check.
    const runtime = createBoundedLlmToolRuntime({
      allowedTools: ['read_file'],
      maxToolCalls: 1, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS tool-budget test fixture
      execute: () => 'ok',
    });
    expect((await runtime.invoke({ tool: 'read_file', args: {} })).ok).toBe(true);
    expect(runtime.remainingCalls()).toBe(0);
    expect(() => renderPromptTemplate('Hello {{missingVar}}', {})).toThrow('missing prompt template variable: missingVar');
  });
});
