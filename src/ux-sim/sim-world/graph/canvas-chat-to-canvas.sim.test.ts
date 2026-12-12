// CANVAS-CHAT-TO-CANVAS — U1 seeds (chat scenarios × fixture variants) and the E1 edges, run on the production pieces.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_SCENARIOS, runChatToCanvasEdges, runChatToCanvasSeeds, simWorldScenarios } from './canvas-chat-to-canvas.js';
import type { SimWorldScenarioContext } from '../types.js';

test('every one-line chat scenario × seed: real chat turn → card → draft door → canvas model → first version only through apply', async () => {
  const result = await runChatToCanvasSeeds();
  // 출처: src/graph-v2/author/scenarios.ts AUTHOR_SCENARIOS — 12 representative lines, one (scope-parallel) needs a base graph
  expect(CHAT_SCENARIOS.map(s => s.id)).not.toContain('scope-parallel');
  expect(CHAT_SCENARIOS).toHaveLength(11);
  expect(result.total).toBe(CHAT_SCENARIOS.length * 3);
  expect(result.runs.filter(r => !r.ok)).toEqual([]);
  expect(result.runs.every(r => r.turnToolCalled && r.unappliedBefore && r.drawn && r.applied)).toBe(true);
}, 120_000);

test('edges: red card · one retry with reasons · same draft once · 404 ids · long line refused · nothing applied', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-to-canvas-edge-test-'));
  try {
    expect(await runChatToCanvasEdges(root)).toEqual({
      redCard: true, retryCarriesReasons: true, cardKeepsOwnLine: true, sameAnswerSameDraft: true,
      unknownId404: true, malformedId404: true, tooLongRefused: true, nothingApplied: true,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('the pack scenarios report green through the sim recorder', async () => {
  const events: string[] = [];
  const ctx = { recorder: { step: () => {}, event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
  for (const scenario of simWorldScenarios) expect(await scenario.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['chat-to-canvas.seeds', 'chat-to-canvas.edges']);
}, 120_000);
