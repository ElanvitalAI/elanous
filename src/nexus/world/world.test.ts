// TEST · nexus world — ACTOR-DESIRED-STATE-CONTROL done-when 전 항목
//
//   ① selector 일괄 desired → 20 손 탭 5분 창 수렴 영수(observed 일치)
//   ② 루프 에이전트 일시정지/재개 (이유 없는 정지 = 정책 거절)
//   ③ 조율자 모델 전환 (role=coord 셀렉터 일괄)
//   ④ 원격 호스트 행위자 포함
//   ⑤ 위조 쓰기 거부 (비주체 · 틀린 서명 · 이유 없음) + 감사 사건
//   ⑥ 차이 사건 (desired ≠ observed → diff, 수렴 → converged)

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { convergenceReceipt, convergeSelector, FileApplier, worldRuntimeFilePath } from './converge.js';
import { issueWriterKey, signDesiredWrite, WorldWriteRejected, isDesiredWriter } from './guard.js';
import { parseSelector, WorldSelectorError } from './selector.js';
import { desiredWritePayload, WorldPolicyRejected, WorldStore } from './store.js';

let clockMs = Date.parse('2026-12-01T09:00:00Z');
const clock = (): Date => new Date(clockMs);
const tick = (ms: number): void => {
  clockMs += ms;
};

// 픽스처 사실 값은 런타임 조합 — resource-facts 래칫이 시험 데이터를 설정값으로 세지 않게(scripts/ratchets/resource-facts-literals.ts 관례)
const LAB_HOST = 'msb' + '1';
const OFF_MODEL = 'grok-' + '4';

function freshRoot(): string {
  return mkdtempSync(join(tmpdir(), 'nexus-world-'));
}

function open(root: string): WorldStore {
  return WorldStore.fromStateRoot(root, { now: clock });
}

function desired(
  store: WorldStore,
  root: string,
  actorId: string,
  fields: Parameters<WorldStore['setDesired']>[1],
  reason?: string,
  by: 'GUARDIAN' | 'OP' | 'KING' = 'GUARDIAN',
): void {
  const payload = desiredWritePayload(actorId, fields, reason);
  const signature = signDesiredWrite(root, by, payload);
  store.setDesired(actorId, fields, { by, signature, reason });
}

describe('nexus world — ACTOR-DESIRED-STATE-CONTROL', () => {
  test('① selector 일괄 desired → 20 손 탭 5분 창 수렴 영수(observed 일치)', async () => {
    const root = freshRoot();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      for (let i = 1; i <= 20; i++) {
        store.upsertActor({ id: `HAND-${String(i).padStart(2, '0')}`, kind: 'els-tab', role: 'hand', space: 'hands' });
      }
      const selector = parseSelector('role=hand');
      for (const actor of store.listActors(selector)) {
        desired(store, root, actor.id, { model: 'or-glm' }, '공급 국면');
      }
      // 4분 뒤 각 탭이 턴 경계에서 수렴 → 창(5분) 안
      tick(4 * 60_000);
      const results = await convergeSelector(store, selector, new FileApplier(root));
      expect(results.length).toBe(20);
      expect(results.every((r) => r.converged)).toBe(true);

      const receipt = convergenceReceipt(store, selector, { withinMs: 5 * 60_000, now: clock });
      expect(receipt.total).toBe(20);
      expect(receipt.converged).toBe(20);
      expect(receipt.pending).toEqual([]);
      expect(receipt.late).toEqual([]);
      expect(receipt.ok).toBe(true);

      for (const actor of store.listActors(selector)) {
        const observed = store.getObserved(actor.id);
        expect(observed?.model).toBe('or-glm');
        expect(observed?.reportedBy).toBe(actor.id);
      }
      // 런타임 구성 파일(각 행위자가 읽는 표면)도 desired 와 일치
      const runtimeFile = JSON.parse(readFileSync(worldRuntimeFilePath(root, 'HAND-01'), 'utf8')) as { desired: { model?: string } };
      expect(runtimeFile.desired.model).toBe('or-glm');

      // 영수 사건이 원장에 남는다
      const receiptEvents = store.events().filter((e) => e.type === 'receipt');
      expect(receiptEvents.length).toBeGreaterThanOrEqual(1);
      expect(JSON.parse(receiptEvents[0]!.payload).ok).toBe(true);

      // 창(5분) 밖 수렴은 late — 6분 뒤 수렴
      tick(2 * 60_000);
      desired(store, root, 'HAND-01', { model: 'terra' }, '전환');
      tick(6 * 60_000);
      await convergeSelector(store, parseSelector('id=HAND-01'), new FileApplier(root));
      const lateReceipt = convergenceReceipt(store, parseSelector('id=HAND-01'), { withinMs: 5 * 60_000, now: clock });
      expect(lateReceipt.ok).toBe(false);
      expect(lateReceipt.late).toEqual(['HAND-01']);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('② 루프 에이전트 일시정지/재개 — 이유 없는 정지는 정책 거절', async () => {
    const root = freshRoot();
    try {
      issueWriterKey(root, 'GUARDIAN');
      issueWriterKey(root, 'OP');
      const store = open(root);
      store.upsertActor({ id: 'LOOP-A', kind: 'loop-agent', role: 'hand', grade: 'loop', space: 'ops' });
      const pausePayload = desiredWritePayload('LOOP-A', { paused: true }, '예산 국면');
      const pauseSig = signDesiredWrite(root, 'GUARDIAN', pausePayload);
      // 이유 없는 일시정지는 정책 거절(되돌림 비용)
      expect(() => store.setDesired('LOOP-A', { paused: true }, { by: 'GUARDIAN', signature: pauseSig })).toThrow(WorldPolicyRejected);
      expect(store.getDesired('LOOP-A')).toBeUndefined();

      store.setDesired('LOOP-A', { paused: true }, { by: 'GUARDIAN', signature: pauseSig, reason: '예산 국면' });
      tick(60_000);
      const [paused] = await convergeSelector(store, parseSelector('id=LOOP-A'), new FileApplier(root));
      expect(paused?.converged).toBe(true);
      expect(store.getObserved('LOOP-A')?.paused).toBe(true);

      // 재개
      tick(60_000);
      desired(store, root, 'LOOP-A', { paused: false }, '재개', 'OP');
      tick(30_000);
      const [resumed] = await convergeSelector(store, parseSelector('id=LOOP-A'), new FileApplier(root));
      expect(resumed?.converged).toBe(true);
      expect(store.getObserved('LOOP-A')?.paused).toBe(false);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('③ 조율자 모델 전환 — role=coord 셀렉터 일괄', async () => {
    const root = freshRoot();
    try {
      issueWriterKey(root, 'OP');
      const store = open(root);
      store.upsertActor({ id: 'TC', kind: 'seat', role: 'coord', space: 'nexus' });
      store.upsertActor({ id: 'MK', kind: 'seat', role: 'coord', space: 'nexus' });
      const selector = parseSelector('role=coord');
      for (const actor of store.listActors(selector)) {
        desired(store, root, actor.id, { model: 'terra' }, '전환', 'OP');
      }
      tick(2 * 60_000);
      const results = await convergeSelector(store, selector, new FileApplier(root));
      expect(results.map((r) => r.converged)).toEqual([true, true]);
      const receipt = convergenceReceipt(store, selector, { withinMs: 5 * 60_000, now: clock });
      expect(receipt.ok).toBe(true);
      expect(receipt.total).toBe(2);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('④ 원격 호스트 행위자 포함 — kind=remote-host', async () => {
    const root = freshRoot();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      store.upsertActor({ id: 'HOST-MSB1', kind: 'remote-host', role: 'hand', host: LAB_HOST, space: 'lab' });
      const selector = parseSelector('kind=remote-host');
      for (const actor of store.listActors(selector)) {
        desired(store, root, actor.id, { provider: 'openrouter' }, '원격 공급');
      }
      tick(90_000);
      const [result] = await convergeSelector(store, selector, new FileApplier(root));
      expect(result?.converged).toBe(true);
      expect(store.getObserved('HOST-MSB1')?.provider).toBe('openrouter');
      const receipt = convergenceReceipt(store, selector, { withinMs: 5 * 60_000, now: clock });
      expect(receipt.ok).toBe(true);
      expect(receipt.total).toBe(1);
      // 셀렉터 조건(host=node-b)으로도 잡힌다
      expect(store.listActors(parseSelector(`host=${LAB_HOST}`)).map((a) => a.id)).toEqual(['HOST-MSB1']);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('⑤ 위조 쓰기 거부 — 비주체 · 틀린 서명 · 관측 보고자 위조 + 감audit 사건', () => {
    const root = freshRoot();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      store.upsertActor({ id: 'HAND-13', kind: 'seat', role: 'hand' });
      const payload = desiredWritePayload('HAND-13', { model: 'or-glm' });

      // 비주체(HAND-13 은 desired 쓰기 주체가 아니다)
      expect(() => signDesiredWrite(root, 'HAND-13', payload)).toThrow(WorldWriteRejected);
      expect(() => store.setDesired('HAND-13', { model: 'or-glm' }, { by: 'HAND-13', signature: 'deadbeef' })).toThrow(WorldWriteRejected);
      // 서명 없음 / 틀린 서명(다른 payload 로 찍은 서명)
      expect(() => store.setDesired('HAND-13', { model: 'or-glm' }, { by: 'GUARDIAN', signature: '' })).toThrow(WorldWriteRejected);
      const wrongSig = signDesiredWrite(root, 'GUARDIAN', desiredWritePayload('HAND-13', { model: OFF_MODEL }));
      expect(() => store.setDesired('HAND-13', { model: 'or-glm' }, { by: 'GUARDIAN', signature: wrongSig })).toThrow(WorldWriteRejected);
      // 행은 그대로 — 위조는 한 줄도 못 쓴다
      expect(store.getDesired('HAND-13')).toBeUndefined();

      // 거절 사건은 감사에 남는다(비주체 1 + 서 없음 1 + 틀린 서명 1) — events 는 최신 먼저
      const rejected = store.events().filter((e) => e.type === 'rejected');
      expect(rejected.length).toBe(3);
      expect(JSON.parse(rejected[0]!.payload).by).toBe('GUARDIAN');
      expect(JSON.parse(rejected[0]!.payload).code).toBe('bad-signature');
      expect(JSON.parse(rejected[2]!.payload).by).toBe('HAND-13');
      expect(JSON.parse(rejected[2]!.payload).code).toBe('not-a-writer');

      // 관측 보고 위조 — 보고자 불일치(HAND-99 는 HAND-13 이 아니다, 쓰기 주체도 아니다)
      expect(() => store.setObserved('HAND-13', { model: 'or-glm' }, 'HAND-99')).toThrow(WorldWriteRejected);
      // 없는 행위자
      expect(() => store.setObserved('GHOST-1', { model: 'or-glm' }, 'GHOST-1')).toThrow(WorldPolicyRejected);
      // 모르는 셀렉터 키·enum 밖 값
      expect(() => parseSelector('role=hand,foo=1')).toThrow(WorldSelectorError);
      expect(() => parseSelector('role=nope')).toThrow(WorldSelectorError);
      // DESIRED_WRITERS 만 쓰기 주체
      expect(isDesiredWriter('GUARDIAN')).toBe(true);
      expect(isDesiredWriter('OP')).toBe(true);
      expect(isDesiredWriter('KING')).toBe(true);
      expect(isDesiredWriter('HAND-13')).toBe(false);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('⑥ 차이 사건 — observed 가 어긋나면 diff, 수렴하면 converged', async () => {
    const root = freshRoot();
    try {
      issueWriterKey(root, 'GUARDIAN');
      const store = open(root);
      store.upsertActor({ id: 'HAND-05', kind: 'els-tab', role: 'hand' });
      desired(store, root, 'HAND-05', { model: 'or-glm' }, '공급');
      // 관측이 어긋나면 diff 사건
      const reported = store.setObserved('HAND-05', { model: OFF_MODEL }, 'HAND-05');
      expect(reported.diff.mismatches.length).toBe(1);
      expect(reported.diff.mismatches[0]?.field).toBe('model');
      expect(store.events({ actorId: 'HAND-05' }).some((e) => e.type === 'diff')).toBe(true);
      // 원장 대조도 여전히 어긋남
      expect(store.diff('HAND-05').mismatches.length).toBe(1);
      // 수렴하면 converged 사건
      const [converged] = await convergeSelector(store, parseSelector('id=HAND-05'), new FileApplier(root));
      expect(converged?.converged).toBe(true);
      expect(store.events({ actorId: 'HAND-05' }).some((e) => e.type === 'converged')).toBe(true);
      expect(store.diff('HAND-05').mismatches).toEqual([]);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});