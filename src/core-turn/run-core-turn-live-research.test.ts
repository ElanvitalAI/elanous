import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as llmModule from '../llm.js';
import { registerResearchRun } from '../nexus/api/research-run-observer.js';
import { buildRunTraversal } from '../nexus/api/harness-traversal.js';
import { appendRunLedgerEntry, loadRunLedger } from '../self-implement/run-ledger.js';
import { runCoreTurn } from './run-core-turn.js';
import { RESEARCH_TURN_DEADLINE_STOP_ERROR } from './research-policy.js';

let mockedResearchOK = true;

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  mock.restore();
});

// mockedResearchOK=false reproduces the real question-plan deadline-abort shape: ok:false, a
// non-empty partial-evidence output (what partialResearchOutput() returns), and
// error: RESEARCH_TURN_DEADLINE_STOP_ERROR — the exact signature run-core-turn.ts checks via
// `hasUsableResearch` before it will still run forced synthesis on partial evidence.
const researchQuestionLadderRunner = async (_request: string, options: import('../auto-research/research-turn.js').ResearchQuestionLadderRunOptions) => {
  options.onGraphEvent?.({ type: 'enter', node: 'question-plan' });
  options.onGraphEvent?.({ type: 'exit', node: 'question-plan', outcome: mockedResearchOK ? 'ok' : 'aborted' });
  if (mockedResearchOK) {
    options.onGraphEvent?.({ type: 'enter', node: 'axes' });
    options.onGraphEvent?.({ type: 'exit', node: 'axes', outcome: 'ok' });
    options.onGraphEvent?.({ type: 'enter', node: 'evidence-check' });
    options.onGraphEvent?.({ type: 'exit', node: 'evidence-check', outcome: 'complete' });
    return { ok: true, output: 'grounded evidence', sourceUrls: [] };
  }
  return { ok: false, output: 'partial evidence before question generation', error: RESEARCH_TURN_DEADLINE_STOP_ERROR, sourceUrls: [] };
};

test('default research registers a live run through final synthesis and exposes its traversal', async () => {
  mockedResearchOK = true;
  const stateRoot = mkdtempSync(join(tmpdir(), 'core-turn-research-run-'));
  roots.push(stateRoot);
  const runId = 'run-00000000-0000-4000-8000-000000000026';
  let modelCalls = 0;
  spyOn(llmModule, 'streamLLMWithTools').mockImplementation(async (_messages, handlers) => {
    modelCalls += 1;
    const text = modelCalls === 1 ? 'provisional answer' : 'synthesized answer';
    handlers.onTurnComplete?.([{ role: 'assistant', content: text, phase: 'final_answer' }]);
    return text;
  });
  await runCoreTurn({
    sessionId: 'live-research-session', runId,
    messages: [{ role: 'user', content: 'deep research: why are bond yields rising?' }],
    tools: [], dispatchTool: async () => null, signal: new AbortController().signal,
    userText: 'deep research: why are bond yields rising?',
  }, {
    researchQuestionLadderRunner,
    researchRunObserverFactory: (id) => registerResearchRun(id, {
      append: (entry) => appendRunLedgerEntry(entry, join(stateRoot, 'run-ledger')),
    }),
  });
  const entries = loadRunLedger(runId, join(stateRoot, 'run-ledger')) ?? [];
  const traversal = buildRunTraversal(runId, entries);
  expect(traversal).toMatchObject({ runId, graphId: 'natural-language-research', status: 'completed' });
  expect(traversal.steps.map(({ node }) => node).at(-1)).toBe('synthesis');
  expect(entries.at(-1)?.event).toBe('run-status');
  expect(entries.at(-1)?.data.runStatus).toBe('completed');
  expect(modelCalls).toBe(2);
});

// AUTOPSY-RUN-NATURAL-LANGUAGE-RESEARCH-QUESTION-PLAN-ABOR: a research ladder that returns ok:false (e.g. its
// question-plan hit RESEARCH_TURN_FINAL_ANSWER_DEADLINE_MS / the per-turn research wall-clock budget) is NOT a run
// failure as long as the turn still delivered real text to the user via its provisional/fallback/forced-synthesis
// answer. Before this fix `researchRunOutcome` was gated on `result.ok` alone, so every budget-driven degrade —
// steady ~44/day, 308 in 7 days — was recorded as a run-ledger `failed` terminal and classified by the autopsy loop
// into the same repeating `natural-language-research:question-plan:aborted` structural cell, even though nothing
// downstream actually failed. The gate now follows whether a user-visible answer was produced, not whether the
// upstream ladder finished inside its own deadline.
test('research ladder returning ok:false still finishes the run as completed when a real answer was delivered', async () => {
  mockedResearchOK = false;
  const stateRoot = mkdtempSync(join(tmpdir(), 'core-turn-research-degraded-'));
  roots.push(stateRoot);
  const runId = 'run-00000000-0000-4000-8000-000000000027';
  spyOn(llmModule, 'streamLLMWithTools').mockImplementation(async (_messages, handlers) => {
    handlers.onTurnComplete?.([{ role: 'assistant', content: 'provisional answer', phase: 'final_answer' }]);
    return 'provisional answer';
  });
  await runCoreTurn({
    sessionId: 'live-research-degraded-session', runId,
    messages: [{ role: 'user', content: 'deep research: why are bond yields rising?' }],
    tools: [], dispatchTool: async () => null, signal: new AbortController().signal,
    userText: 'deep research: why are bond yields rising?',
  }, {
    researchQuestionLadderRunner,
    researchRunObserverFactory: (id) => registerResearchRun(id, {
      append: (entry) => appendRunLedgerEntry(entry, join(stateRoot, 'run-ledger')),
    }),
  });
  const entries = loadRunLedger(runId, join(stateRoot, 'run-ledger')) ?? [];
  expect(entries.at(-1)?.event).toBe('run-status');
  // Was 'failed' before the fix — the question-plan's own ':aborted' node-exit (still present in the traversal)
  // must not, by itself, sink the whole run when a real answer reached the user.
  expect(entries.at(-1)?.data.runStatus).toBe('completed');
});

interface ResearchCancellationCase {
  cancelAt: 'before-delivery' | 'during-delivery';
  synthesisOutcome: 'failed' | 'ok';
  runStatus: 'failed' | 'completed';
}

const cancellationCases: ResearchCancellationCase[] = [
  { cancelAt: 'during-delivery', synthesisOutcome: 'ok', runStatus: 'completed' },
  { cancelAt: 'before-delivery', synthesisOutcome: 'failed', runStatus: 'failed' },
];

test.each(cancellationCases)('research cancellation $cancelAt records $runStatus', async ({ cancelAt, synthesisOutcome, runStatus }) => {
  mockedResearchOK = true;
  const stateRoot = mkdtempSync(join(tmpdir(), 'core-turn-research-delivery-'));
  roots.push(stateRoot);
  const runId = 'run-00000000-0000-4000-8000-000000000028';
  const controller = new AbortController();
  const delivered: string[] = [];
  let modelCalls = 0;
  spyOn(llmModule, 'streamLLMWithTools').mockImplementation(async (_messages, handlers) => {
    const text = ++modelCalls === 1 ? 'provisional answer' : 'synthesized answer';
    if (modelCalls === 2 && cancelAt === 'before-delivery') controller.abort();
    handlers.onTurnComplete?.([{ role: 'assistant', content: text, phase: 'final_answer' }]);
    return text;
  });

  await runCoreTurn({
    sessionId: 'live-research-delivery-session', runId,
    messages: [{ role: 'user', content: 'deep research: why are bond yields rising?' }],
    tools: [], dispatchTool: async () => null, signal: controller.signal,
    userText: 'deep research: why are bond yields rising?',
    callbacks: {
      onTurnComplete(messages) {
        if (modelCalls !== 2) return;
        delivered.push(String(messages.at(-1)?.content));
        if (cancelAt === 'during-delivery') controller.abort();
      },
    },
  }, {
    researchQuestionLadderRunner,
    researchRunObserverFactory: (id) => registerResearchRun(id, {
      append: (entry) => appendRunLedgerEntry(entry, join(stateRoot, 'run-ledger')),
      publish: () => {},
    }),
  });

  expect(delivered).toEqual([cancelAt === 'during-delivery' ? 'synthesized answer' : 'provisional answer']);
  const entries = loadRunLedger(runId, join(stateRoot, 'run-ledger')) ?? [];
  expect(entries.at(-2)?.data).toMatchObject({ node: 'synthesis', outcome: synthesisOutcome });
  expect(entries.at(-1)?.data.runStatus).toBe(runStatus);
});
