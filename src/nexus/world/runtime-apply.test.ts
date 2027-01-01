// TEST · RuntimeApplier — desired 가 실제 런타임 표면에 닿는지 (ACTOR-DESIRED-STATE-CONTROL)
// 손 탭 = seat-model 지시문 · 루프 = level.json off/live + voice-model 오버레이 · 원격 = 주입된 write/read.
// 적용 뒤 observed 는 표면을 다시 읽은 값이다. 표면이 안 바뀌면 수렴이 아니다.

import { GLM_MODEL } from '../../kit/resource-facts/glm-model.js';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convergeSelector } from './converge.js';
import { RuntimeApplier, resolveHandModel, type RuntimeDoc } from './runtime-apply.js';
import { issueWriterKey, signDesiredWrite } from './guard.js';
import { parseSelector } from './selector.js';
import { desiredWritePayload, WorldStore } from './store.js';
import { readWorldVoiceOverlay, agentVoiceSteps, parseLoopVoice } from '../../loop-agent/role-llm.js';

function fresh(): string { return mkdtempSync(join(tmpdir(), 'world-runtime-')); }

function open(root: string): WorldStore {
  return WorldStore.fromStateRoot(root);
}

function desired(store: WorldStore, root: string, id: string, fields: Parameters<WorldStore['setDesired']>[1], reason = '시험'): void {
  const payload = desiredWritePayload(id, fields, reason);
  store.setDesired(id, fields, { by: 'GUARDIAN', signature: signDesiredWrite(root, 'GUARDIAN', payload), reason });
}

describe('RuntimeApplier — ACTOR-DESIRED-STATE-CONTROL 런타임 표면', () => {
  test('손 20탭 model=or-glm → seat-model 지시문(default GLM) + observed 일치', async () => {
    const root = fresh();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      for (let i = 1; i <= 20; i++) store.upsertActor({ id: `HAND-${String(i).padStart(2, '0')}`, kind: 'els-tab', role: 'hand' });
      for (const actor of store.listActors(parseSelector('role=hand'))) desired(store, root, actor.id, { model: 'or-glm' });
      const results = await convergeSelector(store, parseSelector('role=hand'), new RuntimeApplier(root));
      expect(results.length).toBe(20);
      expect(results.every((r) => r.converged)).toBe(true);
      const directive = JSON.parse(readFileSync(join(root, 'seat-model', 'HAND-01.json'), 'utf8')) as { provider: string; model: string; by: string };
      expect(directive.provider).toBe('openrouter');
      expect(directive.model).toBe(`z-ai/${GLM_MODEL}`);
      expect(directive.by).toBe('world-desired');
      expect(store.getObserved('HAND-20')?.model).toBe('or-glm');
      store.close();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('루프 일시정지 → level off · 재개 → live · voice.model 오버레이를 다음 틱이 읽는다', async () => {
    const root = fresh();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      store.upsertActor({ id: 'dsp', kind: 'loop-agent', role: 'coord' });
      desired(store, root, 'dsp', { paused: true, model: 'grok' }, '예산');
      const [paused] = await convergeSelector(store, parseSelector('id=dsp'), new RuntimeApplier(root));
      expect(paused?.converged).toBe(true);
      const level = JSON.parse(readFileSync(join(root, 'loop-agents', 'dsp', 'level.json'), 'utf8')) as { level: string; by: string };
      expect(level.level).toBe('off');
      expect(level.by).toBe('WORLD-DESIRED');
      expect(store.getObserved('dsp')?.paused).toBe(true);
      expect(readWorldVoiceOverlay(root, 'dsp')).toBe('grok');
      const policy = parseLoopVoice({ grades: { super: ['route:terra'] }, agents: { dsp: 'super' } });
      const steps = agentVoiceSteps('dsp', null, policy, `route:${readWorldVoiceOverlay(root, 'dsp')}`);
      expect(steps.override).toBe('route:grok');
      expect(steps.steps[0]).toBe('route:grok');

      desired(store, root, 'dsp', { paused: false }, '재개');
      const [resumed] = await convergeSelector(store, parseSelector('id=dsp'), new RuntimeApplier(root));
      expect(resumed?.converged).toBe(true);
      expect(JSON.parse(readFileSync(join(root, 'loop-agents', 'dsp', 'level.json'), 'utf8')).level).toBe('live');
      expect(store.getObserved('dsp')?.paused).toBe(false);
      store.close();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('조율자 자리 모델 전환 → voice-model 오버레이 · observed 는 다시 읽은 값', async () => {
    const root = fresh();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      store.upsertActor({ id: 'TC', kind: 'seat', role: 'coord' });
      store.upsertActor({ id: 'MK', kind: 'seat', role: 'coord' });
      for (const actor of store.listActors(parseSelector('role=coord'))) desired(store, root, actor.id, { model: 'terra' }, '전환');
      const results = await convergeSelector(store, parseSelector('role=coord'), new RuntimeApplier(root));
      expect(results.map((r) => r.converged)).toEqual([true, true]);
      expect(readWorldVoiceOverlay(root, 'TC')).toBe('terra');
      expect(store.getObserved('MK')?.model).toBe('terra');
      store.close();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('원격 호스트 — 주입된 write 가 실패처럼 빈 read 를 주면 수렴이 아니다', async () => {
    const root = fresh();
    const remote = new Map<string, RuntimeDoc>();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      store.upsertActor({ id: 'HOST-MSB1', kind: 'remote-host', role: 'hand', host: 'msb1' });
      desired(store, root, 'HOST-MSB1', { provider: 'openrouter' }, '원격');
      const applier = new RuntimeApplier(root, {
        writeRemote: (_h, id, doc) => { remote.set(id, doc); },
        readRemote: (_h, id) => remote.get(id),
      });
      const [ok] = await convergeSelector(store, parseSelector('kind=remote-host'), applier);
      expect(ok?.converged).toBe(true);
      expect(remote.get('HOST-MSB1')?.desired.provider).toBe('openrouter');
      expect(store.getObserved('HOST-MSB1')?.provider).toBe('openrouter');

      remote.clear();
      desired(store, root, 'HOST-MSB1', { provider: 'grok' }, '다시');
      const blind = new RuntimeApplier(root, { writeRemote: () => {}, readRemote: () => undefined });
      const [miss] = await convergeSelector(store, parseSelector('id=HOST-MSB1'), blind);
      expect(miss?.converged).toBe(false);
      store.close();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('resolveHandModel — or-glm 은 openrouter default GLM · 모르는 별칭은 모델 그대로', () => {
    expect(resolveHandModel('or-glm')).toEqual({ provider: 'openrouter', model: `z-ai/${GLM_MODEL}` });
    expect(resolveHandModel('terra').provider).toBe('openai-codex');
    expect(resolveHandModel('custom-x').model).toBe('custom-x');
  });
});
