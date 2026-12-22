import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexMissionEffort, measureModel, modelArgs, modelRefusal } from './mission-model.js';

const START = JSON.stringify({ type: 'thread.started', thread_id: 'session-1' }), WORK = JSON.stringify({ type: 'item.completed', item: {} }), DONE = JSON.stringify({ type: 'turn.completed' });
const says = (model: string, parent?: string) => JSON.stringify({ type: 'assistant', ...(parent ? { parent_tool_use_id: parent } : {}), message: { model } });

function codexHome(models: readonly string[]): string {
  const home = mkdtempSync(join(tmpdir(), 'mission-model-')), day = join(home, 'sessions/2026/12/22');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, 'rollout-2026-12-22T10-48-40-session-1.jsonl'), models.map(model => JSON.stringify({ type: 'turn_context', payload: { model } })).join('\n') + '\n{"type":"turn_con');
  return home;
}

test('codex: the model in the session file is the one that answered', () => {
  for (const [models, asked, answered, refused, stops] of [
    [['gpt-6-astra'], undefined, 'gpt-6-astra', null, 0],
    [['gpt-6.1-terra'], 'gpt-6.1-terra', 'gpt-6.1-terra', null, 0],
    [['gpt-6-astra'], 'gpt-6.1-terra', 'gpt-6-astra', 'mission-model-mismatch: gpt-6.1-terra was asked for and gpt-6-astra answered', 1],
    [['gpt-6.1-terra', 'gpt-6-astra'], 'gpt-6.1-terra', 'gpt-6-astra', 'mission-model-mismatch: gpt-6.1-terra was asked for and gpt-6-astra answered', 1],
    [[], 'gpt-6.1-terra', null, 'mission-model-unknown: gpt-6.1-terra was asked for and the codex CLI left no record of the model that answered', 0],
    [[], undefined, null, null, 0],
  ] as const) {
    const home = codexHome(models); let stopped = 0;
    try {
      const m = measureModel('codex', asked, home, () => { stopped++; });
      m.line(START); m.line(WORK); m.line(DONE); m.line('not json');
      expect(m.end()).toBe(refused); expect(m.answered).toBe(answered); expect(stopped).toBe(stops);
    } finally { rmSync(home, { recursive: true, force: true }); }
  }
});

test('codex: a turn the provider refused proves nothing, though the session file names the model', () => {
  const home = codexHome(['gpt-6.1-terra']);
  try {
    const m = measureModel('codex', 'gpt-6.1-terra', home, () => {});
    m.line(START); m.line(JSON.stringify({ type: 'turn.failed' }));
    expect(m.answered).toBeNull(); expect(m.end()).toContain('mission-model-unknown'); expect(m.end(false)).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('claude: its own answers count, a helper on a smaller model does not', () => {
  let stopped = 0;
  const m = measureModel('claude', 'claude-opus-5-5', null, () => { stopped++; });
  for (const line of [says('<synthetic>'), says('claude-haiku', 'tool-1'), says('claude-opus-5-5-20261101')]) m.line(line);
  expect(m.end()).toBeNull(); expect(m.answered).toBe('claude-opus-5-5-20261101');
  m.line(says('claude-opus-5-5-mini'));
  expect(stopped).toBe(1); expect(m.end()).toContain('claude-opus-5-5-mini answered');
});

test('a model is named only to a CLI that can prove it', () => {
  expect(modelArgs('codex', ['exec', '--json', '-'], 'm')).toEqual(['exec', '-m', 'm', '--json', '-']);
  expect(modelArgs('claude', ['-p'], 'm')).toEqual(['--model', 'm', '-p']);
  expect(modelArgs('codex', ['exec', '-'], undefined)).toEqual(['exec', '-']);
  expect(modelArgs('codex', ['exec', '-'], 'm', 'high')).toEqual(['exec', '-m', 'm', '-c', 'model_reasoning_effort="high"', '-']);
  expect([modelRefusal('codex'), modelRefusal('claude')]).toEqual([null, null]);
  for (const agent of ['agy', 'grok', undefined]) expect(modelRefusal(agent)).toContain('does not say which model answered');
});

test('the implement role says how hard its codex model thinks · another model and no model keep the level of the CLI', () => {
  expect(codexMissionEffort('gpt-6.1-terra')).toBe('high');
  expect([codexMissionEffort('gpt-6.3-astra'), codexMissionEffort(undefined)]).toEqual([undefined, undefined]);
});
