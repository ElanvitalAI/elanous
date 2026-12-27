// ⑨ 런컨텍스트 자기인지 단위 테스트 — 자율빌드/측정 컨텍스트서 outward 서피스 억제 규약 잠금.
import { describe, test, expect, afterEach } from 'bun:test';
import {
  getRunContext,
  isAutonomousRunContext,
  childRunContextEnv,
  childLlmSelectionEnv,
} from '../src/agent/run-context.js';

const orig = process.env.ELANOUS_RUN_CONTEXT;
afterEach(() => {
  if (orig === undefined) delete process.env.ELANOUS_RUN_CONTEXT;
  else process.env.ELANOUS_RUN_CONTEXT = orig;
});

describe('run-context (⑨ 서피스 적응)', () => {
  test('기본 production·비자율', () => {
    delete process.env.ELANOUS_RUN_CONTEXT;
    expect(getRunContext()).toBe('production');
    expect(isAutonomousRunContext()).toBe(false);
  });

  test('self-build/benchmark/simulator = 자율(서피스 억제 대상)', () => {
    for (const ctx of ['self-build', 'benchmark', 'simulator'] as const) {
      process.env.ELANOUS_RUN_CONTEXT = ctx;
      expect(getRunContext()).toBe(ctx);
      expect(isAutonomousRunContext()).toBe(true);
    }
  });

  test('알 수 없는 값은 production 으로 방어', () => {
    process.env.ELANOUS_RUN_CONTEXT = 'garbage';
    expect(getRunContext()).toBe('production');
    expect(isAutonomousRunContext()).toBe(false);
  });

  test('childRunContextEnv 전파', () => {
    expect(childRunContextEnv('self-build')).toEqual({ ELANOUS_RUN_CONTEXT: 'self-build' });
  });
});

const childModeCases: Array<{ mode: string | undefined; expected: Record<string, string> }> = [
  { mode: 'real', expected: { ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5', ELANOUS_ESCALATE_EFFORT: 'high', ELANOUS_LLM_MODE: 'real', ELANOUS_REAL_LLM_REQUESTED: '1' } },
  { mode: 'fake', expected: { ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5', ELANOUS_ESCALATE_EFFORT: 'high' } },
  { mode: undefined, expected: { ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5', ELANOUS_ESCALATE_EFFORT: 'high' } },
];
test.each(childModeCases)('named child selection preserves provider/model/effort and relays only real mode: $mode', ({ mode, expected }) => {
  const saved = process.env;
  try {
    process.env = mode ? { NODE_ENV: 'test', ELANOUS_LLM_MODE: mode } : { NODE_ENV: 'test' };
    const env = childLlmSelectionEnv({ provider: 'openai', model: 'gpt-5', effort: 'high', source: 'flag' });
    expect(env).toEqual(expected);
    expect(Object.values(env).every(value => typeof value === 'string')).toBe(true);
  } finally { process.env = saved; }
});

test('unnamed child keeps the existing inherited brain fields without granting a real-mode exception', () => {
  const saved = process.env;
  try {
    process.env = { NODE_ENV: 'test', ELANOUS_LLM_MODE: 'real', ELANOUS_LLM_PROVIDER: 'local', ELANOUS_LLM_MODEL: 'local:fixture', LOCAL_LLM_URL: 'http://fixture.invalid/v1' };
    expect(childLlmSelectionEnv()).toEqual({ ELANOUS_LLM_PROVIDER: 'local', ELANOUS_LLM_MODEL: 'local:fixture', LOCAL_LLM_URL: 'http://fixture.invalid/v1' });
  } finally { process.env = saved; }
});
