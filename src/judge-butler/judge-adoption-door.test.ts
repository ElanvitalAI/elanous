// GRAPH-ADOPTION-CHOKEPOINT c) — the 12-03 replay: OPS-SCRIPTS-TO-GRAPH («운영 스크립트 → 그래프» · done-when «본보기 그래프 실행 영수 ⊕
// 나머지 족별 칸 인계») was signed green on the baseline (same-head receipt ⊕ focused 31/0) while the judge LLM was down — no handoff
// cell, no live run. The conversion-cell door now refuses before the baseline (LLM down or not) and signs once the contract carries
// the four stages and a fresh observation shows real runs with the old path quiet.
import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from './body.js';
import { fileMemory } from './memory.js';
import type { PrFacts } from './done-when.js';
import { loadGraphAdoptionPolicy, type AdoptionObserved } from '../kit/ops-work/adoption.js';

const { live: L } = loadGraphAdoptionPolicy().cells;
const shippedLive = { window_h: L.windowH, min_rows: L.minRows, legacy_calls: L.legacyCalls };

const H = 'a'.repeat(40);
const ID = 'OPS-SCRIPTS-TO-GRAPH';
const pf = new Map([[42045, { pr: 42045, merged: true, landedHead: H, files: ['src/kit/ops-work/x.ts', 'src/kit/ops-work/x.test.ts'], securityFindings: [],
  receipt: { head: H, dir: `PREGATE-GREEN/42045-${H.slice(0, 12)}-minim5`, focusedFiles: 1, focused: { pass: 31, fail: 0 }, focusedExit: 0 },
  binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } satisfies PrFacts]]);
const adoption = {
  graph: 'graphs/ops/fed-observe.yaml',
  sim: { ref: 'supervisors/FED-OBSERVE-REPLAY', replay: '{stateRoot}/fed-observe/latest.json', diff_zero: true },
  callers: [{ id: 'cron', cell: 'FED-OBSERVE-CRON-CUT', file: '{seatState}/OPS/triggers/cron-fed-chatlog-collect-1126-25b8.yaml' }],
  live: { ...shippedLive, effect: { metric: '스냅숏 신선도(분)', before: '30분' } },
  rollback: 'eln loop trigger register <old> (옛 트리거 보관본)',
};

function world(over: { evidence: string; contract?: unknown; observed?: AdoptionObserved | null }) {
  let c: any = { id: ID, status: 'yellow', title: '«운영 스크립트는 그래프 러너로 바꿔야 할 대상» — 본보기 그래프 1', evidence: over.evidence,
    doneCriterion: '1파 정리와 본보기 그래프 1개의 실행 영수 및 나머지 족별 칸 인계가 기록됨', ...(over.contract ? { contract: over.contract } : {}) };
  const mail: string[] = [];
  const ports: ButlerPorts = { memory: fileMemory(mkdtempSync(join(tmpdir(), 'adopt-door-'))), merged: new Set([42045]), freshFacts: () => pf,
    readCell: rid => (rid === ID ? c : null),
    sign: (_id, evidence) => { c = { ...c, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; },
    decomposeCriterion: async () => { throw Error('decomposition unavailable (LLM down · 12-03 replay)'); },
    judgeCriterion: async () => { throw Error('judge not reached'); },
    adoptionObserved: () => over.observed ?? null,
    expireHolds: () => [], post: (_k, _to, body) => { mail.push(body); return 1; }, answerHand: () => null, escalateHand: () => null };
  const run = () => runTick({ now: new Date('2026-12-11T00:00:00Z'), version: '0.4.11', cells: [c], prFacts: pf, holds: [], blocks: [], hands: [] }, ports);
  return { run, mail, get cell() { return c; } };
}

test('scene: a conversion cell with LLM down and a green baseline is NOT signed — the missing stages go to the owner', async () => {
  const w = world({ evidence: '#42045' });
  const r = await w.run();
  expect(r.signed).toEqual([]);
  expect(r.signRefused[0]!.why).toContain('전환 칸 계약 4단 미비 — 빠진 단계 sim · callers · live · rollback');
  expect(w.cell.status).toBe('yellow');
  expect(w.mail.some(b => b.includes('전환 칸 계약 4단 미비'))).toBe(true);
}, 120_000); // 출처: #45164 pregate msb1 부하 실측 21s(판정 집사 첫 틱 모듈 적재) > 기본 5s

test('stages declared but the graph never ran (runs 0 · old cron still fires) → still not signed', async () => {
  const w = world({ evidence: '#42045\neffect-after: 스냅숏 신선도(분) 5\nhandoff: RAIL-HOSTS-MAP', contract: { contract: 'goal-contract@1', core: [], edges: [], adoption },
    observed: { at: '2026-12-10T22:00:00Z', graphId: 'fed-observe', file: 'graphs/ops/fed-observe.yaml', owner: 'GUARDIAN', windowH: 24, runs: 0, okRuns: 0, ledgerRuns: 0, ledgerRows: 0,
      legacyCalls: 96, legacySources: ['trigger:cron-fed-chatlog-collect-1126-25b8×96'], registered: false, lastRunAt: null } });
  const r = await w.run();
  expect(r.signed).toEqual([]);
  expect(r.signRefused[0]!.why).toContain('실제 런 부족');
}, 120_000); // 출처: #45164 pregate msb1 부하 실측 21s(판정 집사 첫 틱 모듈 적재) > 기본 5s

test('four stages ⊕ real runs ⊕ old path quiet ⊕ effect after ⊕ handoff → the adoption door opens (the contract settlement judges the rest)', async () => {
  const w = world({ evidence: '#42045\neffect-after: 스냅숏 신선도(분) 5\nhandoff: RAIL-HOSTS-MAP', contract: { contract: 'goal-contract@1', core: [], edges: [], adoption },
    observed: { at: '2026-12-10T23:45:00Z', graphId: 'fed-observe', file: 'graphs/ops/fed-observe.yaml', owner: 'GUARDIAN', windowH: 24, runs: 48, okRuns: 48, ledgerRuns: 48, ledgerRows: 48,
      legacyCalls: 0, legacySources: [], registered: true, lastRunAt: '2026-12-10T23:30:00Z' } });
  const r = await w.run();
  // the adoption door is open: what remains is the goal contract's own settlement (core proof), never an adoption reason
  const why = r.signRefused.map(x => x.why).join(' | ');
  expect(why).not.toMatch(/전환 칸|실제 런|옛 경로|효과 후|인계 칸/u);
  expect(why).toContain('Complete core');
}, 120_000); // 출처: #45164 pregate msb1 부하 실측 21s(판정 집사 첫 틱 모듈 적재) > 기본 5s
