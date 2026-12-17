import { expect, test } from 'bun:test';
import { parsePlaytestPolicy, playtestPolicy } from './browser-playtest-policy.js';

test('the shipped policy parses; every bound is required and malformed values fail closed', () => {
  const shipped = playtestPolicy();
  expect(shipped).not.toBeNull();
  const ok = { playtest: { allowed_origins: ['http://127.0.0.1:1'], max_recipe_steps: 2, max_actions: 3, max_run_ms: 4 } }; // 출처: #47647 정책 필드별 fail-closed 경계값
  expect(parsePlaytestPolicy(ok)).toEqual({ origins: ['http://127.0.0.1:1'], maxSteps: 2, maxActions: 3, maxRunMs: 4 }); // 출처: #47647 정책 필드별 fail-closed 경계값
  const broken = [
    null, {}, { playtest: { ...ok.playtest, allowed_origins: [] } },
    { playtest: { ...ok.playtest, allowed_origins: ['http://127.0.0.1:1/'] } },
    { playtest: { ...ok.playtest, allowed_origins: ['javascript:alert(1)'] } },
    { playtest: { ...ok.playtest, allowed_origins: ['http://u:p@127.0.0.1:1'] } },
    { playtest: { ...ok.playtest, max_actions: 0 } }, // 출처: #47647 정책 필드별 fail-closed 경계값
    { playtest: { ...ok.playtest, max_run_ms: '4' } },
    { playtest: { ...ok.playtest, max_recipe_steps: 1.5 } }, // 출처: #47647 정책 필드별 fail-closed 경계값
    { playtest: { allowed_origins: ['http://127.0.0.1:1'], max_recipe_steps: 2, max_actions: 3 } }, // 출처: #47647 정책 필드별 fail-closed 경계값
  ];
  for (const pack of broken) expect(parsePlaytestPolicy(pack)).toBeNull();
});
