import { expect, test } from 'bun:test';
import { dispatchKnowledgeQuery } from '../../../knowledge/tools/knowledge-query.js';
import { simWorldScenarios } from './appw-pack-missing-cards.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the existing architecture pack identity selects the expanded cards through the real query path', async () => {
  const result = await dispatchKnowledgeQuery(
    { question: 'FE BE DB 시험 배포 아키텍처 설계' },
    { resolvePack: () => ({ kind: 'none' }), bundledSystemArchitecture: true },
  );
  expect(result.selectedPack?.id).toBe('pack:system-architecture-public@0.2.1');
  expect(result.pack_hits?.[0]?.ref).toContain('pack:system-architecture-public@0.2.1#');
  const events: Array<{ name: string; data: unknown }> = [];
  const context = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
  expect(events).toEqual([expect.objectContaining({ name: 'architecture-pack.cards', data: expect.objectContaining({ packVersion: 'pack:system-architecture-public@0.2.1', asked: 3, onlyWhen: true }) })]);
});
