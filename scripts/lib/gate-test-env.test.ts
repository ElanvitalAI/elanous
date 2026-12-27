import { expect, test } from 'bun:test';
import { GATE_POD_ENV_BASELINE, gateTestBaseline, withGateTestEnv } from './gate-test-env.js';

test('self gate receives the release test baseline while preserving explicit provider endpoints and fake-LLM off', () => {
  const env = withGateTestEnv({ TZ: 'Asia/Seoul', LANG: 'C', OPENAI_BASE_URL: 'http://127.0.0.1:9999', ELANOUS_TEST_FAKE_LLM: '0' });
  expect(env).toMatchObject({ TZ: 'UTC', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
    OPENAI_BASE_URL: 'http://127.0.0.1:9999', ELANOUS_TEST_FAKE_LLM: '0' });
  expect(withGateTestEnv({}).ELANOUS_TEST_FAKE_LLM).toBe(GATE_POD_ENV_BASELINE.ELANOUS_TEST_FAKE_LLM);
  expect(gateTestBaseline({ ELANOUS_TEST_FAKE_LLM: '0' })).toMatchObject({ TZ: 'UTC', ELANOUS_TEST_FAKE_LLM: '0' });
});

test('withGateTestEnv normalizes TMPDIR out of .elanous state roots and pins GIT_TERMINAL_PROMPT', () => {
  const polluted = withGateTestEnv({ TMPDIR: '/tmp/test-home/.elanous/elans/runs/r1/tmp' });
  expect(polluted.TMPDIR).not.toContain('.elanous');
  expect(polluted.GIT_TERMINAL_PROMPT).toBe('0');
  const clean = withGateTestEnv({ TMPDIR: '/tmp/custom-gate-tmp', GIT_TERMINAL_PROMPT: '1' });
  expect(clean.TMPDIR).toBe('/tmp/custom-gate-tmp');
  expect(clean.GIT_TERMINAL_PROMPT).toBe('1');
});
