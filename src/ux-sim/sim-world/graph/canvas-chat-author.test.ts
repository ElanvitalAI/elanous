import { expect, test } from 'bun:test';
import { canvasGraph, simWorldScenarios } from './canvas-chat-author.js';
import { authorGraph } from '../../../graph-v2/author/author.js';
import { checkScope } from '../../../graph-v2/author/scope-lock.js';
import type { SimWorldScenarioContext } from '../types.js';

test('canvas chat scene exercises production author and scope lock', async () => {
  const events: Array<{ name: string; data: any }> = [];
  const ctx = { recorder: { step: () => {}, event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
  const result = await simWorldScenarios[0]!.run(ctx);
  expect(result).toEqual({ ok: true });
  expect(events.map(event => event.name)).toEqual(['author.full', 'author.scope', 'author.retry']);
  expect(events[0]!.data.applicable).toBe(true);
  expect(Object.values(events[0]!.data.checks).every((check: any) => check.pass)).toBe(true);
  expect(events[1]!.data).toEqual({ check: { pass: false, reason: '범위 밖 변경 1건' }, calls: 2 });
  expect(events[2]!.data.calls).toBe(2);
  expect(events[2]!.data.reasons.some((reason: string) => reason.startsWith('schema:'))).toBe(true);
});

test('actual author and scope lock reject an added outside targetless edge', async () => {
  const candidate = `${canvasGraph}  - { from: notify }\n`;
  const nodeIds = ['fetch', 'summarize', 'route'];
  expect(checkScope(canvasGraph, candidate, nodeIds)).toMatchObject({ pass: false, outOfScope: 1 });
  const result = await authorGraph({ request: '이 구간을 병렬로', currentYaml: canvasGraph, scope: { nodeIds } },
    // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
    { callLLM: async () => candidate, existingIds: () => new Set<string>(), maxAttempts: 1 });
  expect(result.checks.scope).toEqual({ pass: false, reason: '범위 밖 변경 1건' });
  expect(result.applicable).toBe(false);
});
