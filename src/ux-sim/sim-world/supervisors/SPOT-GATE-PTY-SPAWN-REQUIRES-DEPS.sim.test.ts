import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SPOT-GATE-PTY-SPAWN-REQUIRES-DEPS.js';

test('supervisors/SPOT-GATE-PTY-SPAWN-REQUIRES-DEPS', async () => {
  const events: unknown[] = [];
  const ctx = { universeRoot: '/tmp', recorder: { event(_n: string, p: unknown) { events.push(p); } } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  // 출처: #49469 NUMGUARD — not-ready 판정 이벤트가 최소 1건 기록됨을 단언한다
  expect(events.length).toBeGreaterThan(0);
});
