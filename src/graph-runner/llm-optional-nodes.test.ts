import { describe, expect, test } from 'bun:test';
import { executeLlmNodeContract, validateLlmNodeContract } from './llm-node-contract.js';

describe('GRAPH-LLM-NODE-CONTRACTS: optional extract & summarize declarative nodes', () => {
  test('extract node validates schema strictly with retry recovery and fail-edge closure', async () => {
    const validated = validateLlmNodeContract({
      kind: 'extract',
      prompt: 'Extract structured fields from: {{raw}}',
      roleLlm: 'extractor',
      domainPacks: ['intake-extract'],
      memoryScopes: ['instance'],
      maxRetries: 1, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS single-retry test fixture
      outputSchema: {
        type: 'object',
        required: ['title', 'tags'],
        additionalProperties: false,
        properties: {
          title: { type: 'string', minLength: 1 }, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS non-empty string schema fixture
          tags: { type: 'array', items: { type: 'string' } },
        },
      },
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error('expected valid extract contract');

    const extracted = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { raw: 'Release 0.4.12 readiness checklist' },
      invokeLlm: async (req) =>
        req.attempt === 1
          ? { json: { title: '' } }
          : { json: { title: 'Release 0.4.12', tags: ['release', 'readiness'] } },
    });
    expect(extracted).toEqual({
      ok: true,
      outcome: 'ok',
      data: { title: 'Release 0.4.12', tags: ['release', 'readiness'] },
      attempts: 2, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS expected attempt count (1 initial + 1 retry)
    });

    const failed = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { raw: 'broken' },
      invokeLlm: async () => ({ json: { unexpected: true } }),
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.outcome).toBe('fail');
      expect(failed.reason).toBe('schema-validation-exhausted');
    }
  });

  test('summarize node enforces non-empty bounded summary and closes overflow on fail edge', async () => {
    const validated = validateLlmNodeContract({
      kind: 'summarize',
      prompt: 'Summarize briefly: {{document}}',
      roleLlm: 'summarizer',
      memoryScopes: ['instance', 'global'],
      maxRetries: 1, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS single-retry test fixture
      maxSummaryChars: 60, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS summary-cap test fixture
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error('expected valid summarize contract');

    const okSummary = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { document: 'Long incident report...' },
      invokeLlm: async (req) =>
        req.attempt === 1
          ? { text: 'x'.repeat(80) }
          : { json: { summary: 'Incident mitigated cleanly.', keyPoints: ['Root cause fixed'] } },
    });
    expect(okSummary).toEqual({
      ok: true,
      outcome: 'ok',
      data: { summary: 'Incident mitigated cleanly.', keyPoints: ['Root cause fixed'] },
      attempts: 2, // 출처: #41775 GRAPH-LLM-NODE-CONTRACTS expected attempt count (1 initial + 1 retry)
    });

    const failedSummary = await executeLlmNodeContract({
      spec: validated.spec,
      variables: { document: 'Empty output case' },
      invokeLlm: async () => ({ text: '   ' }),
    });
    expect(failedSummary.ok).toBe(false);
    if (!failedSummary.ok) {
      expect(failedSummary.outcome).toBe('fail');
      expect(failedSummary.reason).toBe('summary-validation-exhausted');
    }
  });
});
