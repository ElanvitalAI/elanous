import { afterEach, beforeEach, expect, test } from 'bun:test';
import { extractLlmModeFlag, applyLlmModeFlagFromArgv, harnessAskNamesABrain } from './llm-mode-flag.js';
import { fakeBrainDespiteRealAsk } from './llm-mode-flag.js';

const priorArgv = process.argv;
const priorEnv = process.env;

beforeEach(() => {
  process.env = { ...priorEnv };
  for (const key of ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_REAL_LLM_REQUESTED', 'ELANOUS_LLM_PROVIDER', 'ELANOUS_LLM_MODEL']) delete process.env[key];
});

afterEach(() => {
  process.argv = priorArgv;
  process.env = priorEnv;
});

test('global LLM mode flag is removed before command parsing and last override wins', () => {
  expect(extractLlmModeFlag(['bun', 'elanous', '--fake-llm', 'chat', '--real-llm', 'hello'])).toEqual({
    mode: 'real', argv: ['bun', 'elanous', 'chat', 'hello'],
  });
});

test('no global LLM mode flag leaves argv unchanged', () => {
  expect(extractLlmModeFlag(['bun', 'elanous', 'chat'])).toEqual({
    mode: undefined, argv: ['bun', 'elanous', 'chat'],
  });
});

test('mode-like values after -- remain literal command arguments', () => {
  expect(extractLlmModeFlag(['bun', 'elanous', 'chat', '--', '--real-llm'])).toEqual({
    mode: undefined, argv: ['bun', 'elanous', 'chat', '--', '--real-llm'],
  });
});

test('isolated CLI defaults to forced fake and masks inherited real mode', () => {
  process.argv = ['bun', 'elanous', 'dev'];
  process.env.ELANOUS_LLM_MODE = 'real';
  applyLlmModeFlagFromArgv(true);
  expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
});

test('harness ask --real-llm with a named brain keeps real mode in a test folder', () => {
  process.argv = ['bun', 'elanous', '--real-llm', 'harness', 'ask', 'GOAL.md', '--child-llm-provider', 'grok', '--child-llm-model', 'grok-4'];
  process.env.ELANOUS_LLM_MODE = 'fake';
  applyLlmModeFlagFromArgv(true);
  expect(process.env.ELANOUS_LLM_MODE).toBe('real');
  expect(process.argv).toEqual(['bun', 'elanous', 'harness', 'ask', 'GOAL.md', '--child-llm-provider', 'grok', '--child-llm-model', 'grok-4']);
});

test('harness ask without --real-llm stays on the fake brain in a test folder', () => {
  process.argv = ['bun', 'elanous', 'harness', 'ask', 'GOAL.md', '--child-llm-provider', 'grok', '--child-llm-model', 'grok-4'];
  delete process.env.ELANOUS_LLM_MODE;
  expect(applyLlmModeFlagFromArgv(true)).toBe('fake');
});

test('harness ask --real-llm without a brain name stays fake in a test folder', () => {
  process.argv = ['bun', 'elanous', '--real-llm', 'harness', 'ask', 'GOAL.md'];
  applyLlmModeFlagFromArgv(true);
  expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
});

test('unnamed real request in a test folder may run with the default fake brain', () => {
  process.argv = ['bun', 'elanous', '--real-llm', 'harness', 'ask', 'GOAL.md'];
  expect(applyLlmModeFlagFromArgv(true)).toBe('fake');
  expect(fakeBrainDespiteRealAsk()).toBeUndefined();
});

test('ELANOUS_TEST_FAKE_LLM still forces fake even when harness ask names a brain', () => {
  process.argv = ['bun', 'elanous', '--real-llm', 'harness', 'ask', 'GOAL.md', '--child-llm-provider', 'grok'];
  process.env.ELANOUS_TEST_FAKE_LLM = '1';
  applyLlmModeFlagFromArgv(false);
  expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
  expect(process.env.ELANOUS_REAL_LLM_REQUESTED).toBe('1');
});

test.each([
  { name: 'inherited named implementation brain', env: { ELANOUS_REAL_LLM_REQUESTED: '1', ELANOUS_LLM_MODE: 'real', ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5' }, args: ['dev', '--implement', 'goal'], mode: 'real' },
  { name: 'unmarked inherited real stays fake', env: { ELANOUS_LLM_MODE: 'real', ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5' }, args: ['dev', '--implement', 'goal'], mode: 'fake' },
  { name: 'empty child brain stays fake', env: { ELANOUS_REAL_LLM_REQUESTED: '1', ELANOUS_LLM_MODE: 'real', ELANOUS_LLM_PROVIDER: '', ELANOUS_LLM_MODEL: 'gpt-5' }, args: ['dev', '--implement', 'goal'], mode: 'fake' },
  { name: 'explicit fake wins in the child', env: { ELANOUS_REAL_LLM_REQUESTED: '1', ELANOUS_LLM_MODE: 'real', ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5' }, args: ['dev', '--implement', '--fake-llm', 'goal'], mode: 'fake' },
  { name: 'unrelated command cannot inherit the exception', env: { ELANOUS_REAL_LLM_REQUESTED: '1', ELANOUS_LLM_MODE: 'real', ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5' }, args: ['chat', 'goal'], mode: 'fake' },
  { name: 'implement after delimiter is literal', env: { ELANOUS_REAL_LLM_REQUESTED: '1', ELANOUS_LLM_MODE: 'real', ELANOUS_LLM_PROVIDER: 'openai', ELANOUS_LLM_MODEL: 'gpt-5' }, args: ['dev', '--', '--implement'], mode: 'fake' },
])('$name', ({ env, args, mode }) => {
  Object.assign(process.env, env);
  process.argv = ['bun', 'elanous', ...args];
  expect(applyLlmModeFlagFromArgv(true)).toBe(mode);
});

test.each([
  { args: ['harness', 'ask', 'goal', '--child-llm-provider=openai'], named: true },
  { args: ['harness', 'say', 'goal', '--child-llm-provider', 'openai'], named: true },
  { args: ['harness', 'ask', 'goal', '--', '--child-llm-provider', 'openai'], named: false },
  { args: ['chat', 'harness', 'ask', '--child-llm-provider', 'openai'], named: false },
  { args: ['harness', 'ask', 'goal', '--child-llm-provider='], named: false },
  { args: ['harness', 'ask', 'goal', '--child-llm-provider', '--json'], named: false },
])('brain selection respects command and argument boundaries: $args', ({ args, named }) => {
  expect(harnessAskNamesABrain(['bun', 'elanous', ...args])).toBe(named);
});

test('explicit --real-llm on ask/chat/agent keeps real mode when allowExplicitRealCli is set', () => {
  for (const cmd of ['ask', 'chat', 'agent']) {
    process.argv = ['bun', 'elanous', cmd, '--real-llm', 'say ok'];
    Reflect.deleteProperty(process.env, 'ELANOUS_LLM_MODE');
    expect(applyLlmModeFlagFromArgv(true, true)).toBe('real');
    expect(process.env.ELANOUS_LLM_MODE).toBe('real');
    expect(process.argv).toEqual(['bun', 'elanous', cmd, 'say ok']);
  }
  process.argv = ['bun', 'elanous', 'dev', '--real-llm'];
  expect(applyLlmModeFlagFromArgv(true, true)).toBe('fake');
  process.argv = ['bun', 'elanous', 'harness', 'ask', 'GOAL.md', '--real-llm'];
  expect(applyLlmModeFlagFromArgv(true, true)).toBe('fake');
});
