import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { runLightNode } from '../../../graph-runner/light-node-door.js';
import type { InProcessHandlerContext, InProcessHandlerRegistry } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario } from '../types.js';

const policy = () => parse(readFileSync('graphs/policies/loop-run-in-process.yaml', 'utf8')) as unknown;
const context = (id: string): InProcessHandlerContext => ({ graphId: id, runId: id, nodeId: id, input: {}, outputs: {} });
const node = (kind: string, id: string) => ({ nodeId: id, kind, recipe: 'handler:kit-mail-route' });

const spawnScope = new AsyncLocalStorage<{ node: number; bun: number }>();
let activeSpies = 0; // 출처: 병렬 장면의 공유 spy 참조 수 초기값
let restoreSpies: (() => void) | undefined;
async function observeSpawns(check: () => Promise<void>): Promise<void> {
  if (activeSpies++ === 0) { // 출처: 최초 관측자만 설치
    const originalNode = childProcess.spawn;
    const originalBun = Bun.spawn;
    const nodeSpy = spyOn(childProcess, 'spawn').mockImplementation(((...args: unknown[]) => {
      const counts = spawnScope.getStore();
      if (counts) { counts.node++; return {}; }
      return Reflect.apply(originalNode, childProcess, args);
    }) as typeof childProcess.spawn);
    const bunSpy = spyOn(Bun, 'spawn').mockImplementation(((...args: unknown[]) => {
      const counts = spawnScope.getStore();
      if (counts) { counts.bun++; return {}; }
      return Reflect.apply(originalBun, Bun, args);
    }) as typeof Bun.spawn);
    restoreSpies = () => { nodeSpy.mockRestore(); bunSpy.mockRestore(); };
  }
  const counts = { node: 0, bun: 0 }; // 출처: 계약 C1 spawn 계수 초기값
  try {
    await spawnScope.run(counts, check);
    assert.equal(counts.node, 0, 'child_process.spawn calls'); // 출처: 계약 C1 자식 spawn 0
    assert.equal(counts.bun, 0, 'Bun.spawn calls'); // 출처: 계약 C1 자식 spawn 0
  } finally {
    if (--activeSpies === 0) { restoreSpies?.(); restoreSpies = undefined; } // 출처: 마지막 관측자 종료
  }
}

function scenario(id: string, title: string, check: (id: string) => Promise<void>): SimWorldScenario {
  return { id, title, async run({ recorder, scenarioId }) {
    try { await check(scenarioId); return { ok: true }; }
    catch (error) {
      const diff = error instanceof Error ? error.message : String(error);
      recorder.event('light-node.regression', { diff });
      return { ok: false, diff };
    }
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario('LOOP-IN-PROCESS-LIGHT-NODES', 'Real handlers run without spawning', async id => {
    await observeSpawns(async () => {
    for (const kind of ['code', 'decision', 'verify']) {
      for (let i = 0; i < 10; i++) { // 출처: 계약 C1 종류 셋에 총 30개
        const choice = await runLightNode(node(kind, id), context(id), policy());
        assert.equal(choice.ran, 'in-process');
        if (choice.ran === 'in-process') assert.deepEqual(choice.result, { ok: true, outcome: 'done', result: { bypass: false }, evidence: { policy: 'mail-route' } });
      }
    }
    const gate = await runLightNode(node('gate', id), context(id), policy());
    assert.equal(gate.ran, 'in-process');
    if (gate.ran === 'in-process') assert.equal(gate.result.ok, true);
    });
    const excluded = await runLightNode(node('external', id), context(id), policy());
    assert.equal(excluded.ran, 'spawn');
    if (excluded.ran === 'spawn') assert(excluded.why.length > 0); // 출처: 정책 밖 노드 거절 이유
  }),
  scenario('LOOP-IN-PROCESS-NODE-THROWS', 'Exceptions stay local to the node', async id => {
    const registry: InProcessHandlerRegistry = { explode: () => { throw new Error('simulated failure'); } };
    const failed = await runLightNode({ ...node('code', id), recipe: 'handler:explode' }, { ...context(id), registry }, policy());
    assert.equal(failed.ran, 'in-process');
    if (failed.ran === 'in-process') {
      assert.equal(failed.result.ok, false);
      assert.equal(failed.result.outcome, '__threw__');
      assert.match(failed.result.error ?? '', /simulated failure/);
    }
    const next = await runLightNode(node('decision', id), context(id), policy());
    assert.equal(next.ran, 'in-process');
    if (next.ran === 'in-process') assert.equal(next.result.ok, true);
  }),
  scenario('LOOP-IN-PROCESS-POLICY-REFUSED', 'Invalid policies refuse all nodes', async id => {
    let calls = 0; // 출처: 계약 E2 핸들러 호출 계수 초기값
    let spawns = 0; // 출처: 계약 E2 fallback 계수 초기값
    const registry: InProcessHandlerRegistry = { counted: () => { calls++; return { ok: true, outcome: 'done' }; } };
    const spawn = () => { spawns++; };
    for (const invalid of [{ in_process_kinds: [] }, { in_process_kinds: ['code', 7] }, { in_process_kinds: 'code' }]) { // 출처: 계약 E2 잘못된 항목의 형식 예시
      for (const kind of ['code', 'decision', 'verify', 'gate']) {
        const choice = await runLightNode({ ...node(kind, id), recipe: 'handler:counted' }, { ...context(id), registry }, invalid);
        assert.equal(choice.ran, 'spawn');
        if (choice.ran === 'spawn') { assert(choice.why.length > 0); spawn(); } // 출처: 계약 E2 비어 있지 않은 이유 목록
      }
    }
    assert.equal(calls, 0); // 출처: 계약 E2 핸들러 미실행
    assert.equal(spawns, 12); // 출처: 세 정책 입력 × 네 종류
  }),
];
