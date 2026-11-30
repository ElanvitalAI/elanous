// LOOP-TAB-PARITY ⑥ — the memory layers read each other: a tab's `eln memory search` reads loop agents' knowhow (K-ids) ·
// lessons · cases (loopAgentRecall ⊕ the repo pack of an agent with no home yet), and a loop's voice context carries the seats'
// shared memory (_common). Expectations are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopAgentRecall } from './cli.js';
import { addLesson, fileAgentMemory, grepKnowhowText, loopRecallLine, recall, seatCommonRecall } from './memory.js';

const PACK = `# 시험 팩

## K-SIMLOOP-001 과부하 호스트는 경로부터 돌린다 (2026-11-27)
- 상황: 한 호스트 load 가 높을 때.
- 처방(힐링): 한가한 로컬로 보낸다.
- 종류: playbook
- 검증: 2026-11-27 참 (시험)
- 출처: 시험 · 상태: active
`;

describe('seat → loop: eln memory search reads loop memory', () => {
  test('a home lesson and a repo-only K-id pack are both found, labelled by agent', () => {
    const state = mkdtempSync(join(tmpdir(), 'ltp-mem-state-'));
    const cards = mkdtempSync(join(tmpdir(), 'ltp-mem-cards-'));
    const mem = fileAgentMemory(state, 'homed', 'OP');
    addLesson(mem, '호스트 A 과부하 때 pregate 는 호스트 B 로', 'host-overload', 'OP', new Date('2026-11-30T01:00:00Z'));
    mkdirSync(join(cards, 'simloop'), { recursive: true });
    writeFileSync(join(cards, 'simloop', 'knowhow.md'), PACK);
    const hits = loopAgentRecall('과부하 호스트', 8, state, cards);
    expect(hits.map(h => `${h.agent}/${h.where}`).sort()).toEqual(['homed/lesson', 'simloop/knowhow']);
    const k = hits.find(h => h.agent === 'simloop')!;
    expect(loopRecallLine(k)).toBe('  [loop:simloop · knowhow 2026-11-27 00:00] ## K-SIMLOOP-001 과부하 호스트는 경로부터 돌린다 (2026-11-27)');
  });

  test('a repo pack with no matching token returns nothing', () => {
    expect(grepKnowhowText('simloop', PACK, '전혀없는단어')).toEqual([]);
  });
});

describe('loop → seat: the voice context carries _common', () => {
  test('seatCommonRecall reads the shared store and recall prints it under its own header', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ltp-common-'));
    writeFileSync(join(dir, 'crown-land-order.md'), '---\nname: crown-land-order\ndescription: 착지는 판정국 자치 — 직접 착지 금지\ntype: feedback\n---\n착지는 판정국이 한다.\n');
    const lines = seatCommonRecall('착지 판정국', 3, dir);
    expect(lines).toEqual(['- [_common] crown-land-order: 착지는 판정국 자치 — 직접 착지 금지']);
    const state = mkdtempSync(join(tmpdir(), 'ltp-mem-state2-'));
    const r = recall(fileAgentMemory(state, 'homed', 'OP'), '착지', new Date('2026-11-30T01:00:00Z'), { common: lines, mark: false });
    expect(r.text).toBe('## 자리 공용 기억\n- [_common] crown-land-order: 착지는 판정국 자치 — 직접 착지 금지');
    expect(seatCommonRecall('착지', 3, join(dir, 'missing'))).toEqual([]);
  });
});
