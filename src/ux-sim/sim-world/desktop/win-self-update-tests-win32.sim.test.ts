import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-self-update-tests-win32.js';

test('WIN-SELF-UPDATE-TESTS-WIN32 classifies 25 Windows failures and proves win32 self-update fixes', async () => {
  const events: Array<{ name: string; payload: unknown }> = [];
  const recorder = { event(name: string, payload?: unknown) { events.push({ name, payload }); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop',
      scenarioId: scenario.id,
      engine: 'legacy',
      seed: 1,
      universeRoot: '',
      random: () => 0,
      device: () => { throw new Error('no device'); },
      recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events.map((e) => e.name)).toEqual(['win32.self-update.triage']);
  const payload = events[0]?.payload as { rows?: Array<{ row: string }> };
  expect(payload.rows?.map((r) => r.row)).toEqual([
    '진짜 디렉터리 current 거절',
    '백업 경로 실패 시 옛 current 유지',
    '교체 후 백업 제거 EBUSY 시 current·install.json 성공 유지',
    '복원 relink 실패 시 새 current와 install.json 일치',
  ]);
}, 30000);
