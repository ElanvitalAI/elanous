// ELAN-JUDGE-REVIEW — the declared resident organs (kit/elan-resident/declared): capsule failure classes · the scale organ run file ·
// the listed-body pass (judge-butler path) · the supervisorTick fill (review-loop path). Expected values are independent literals.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentKpi } from '../../loop-agent/v3/agent-yaml.js';
import type { AgentBody, BodyCtx } from '../../loop-agent/runtime.js';
import { CAPSULE_ORGAN_FILE, capsuleCauseLine, capsuleFailureClass, runListedElan, scaleOrganRun, withDeclaredOrgans, writeScaleOrganFile } from './declared.js';
import type { ElanContractFile, ElanObservation, ElanOrganDeps, ElanResidentSpec, MissingOrganRow } from './index.js';

const T0 = new Date('2026-12-06T04:00:00.000Z');
const ONE_MINUTE = 60_000; // test clock unit — one minute in ms (a unit, not a tuning bound)
const at = (m: number): Date => new Date(T0.getTime() + m * ONE_MINUTE);

const R401 = { signed: false, commitReason: 'door-failed', doorOutcome: { ok: false, reason: 'exit-1', summary: 'remote: HTTP 401 Unauthorized' } };
const RACCESS = { signed: false, commitReason: 'door-failed', doorOutcome: { ok: false, reason: 'exit-1', summary: '❌ 등록 시험 호스트 … gcp3(push-failed rc=128: Please make sure you have the correct access rights' } };
const RDELTA = { signed: false, commitReason: 'door-failed', doorOutcome: { ok: false, reason: 'exit-2', summary: 'pregate: delta-diff-unavailable for head 01a2' } };
const RTALLY = { signed: false, commitReason: 'door-failed', doorOutcome: { ok: false, reason: 'exit-1', summary: ' 10 expect() calls | Ran 3 tests across 1 file. [8.75s]' } };
const ROK = { signed: true, committed: true, doorOutcome: { ok: true, reason: 'ok', summary: 'green' } };

describe('capsule failure classes', () => {
  test('a cause word beats a test tally', () => {
    expect(capsuleFailureClass(R401)).toBe('door-failed/exit-1: 401');
    expect(capsuleFailureClass(RACCESS)).toBe('door-failed/exit-1: push-failed');
    expect(capsuleFailureClass(RDELTA)).toBe('door-failed/exit-2: delta-diff-unavailable');
    expect(capsuleFailureClass(RTALLY)).toBe('door-failed/exit-1');
    // 12-06 live receipts (judge-butler · review-loop capsule-receipts.jsonl)
    expect(capsuleFailureClass({ commitReason: 'door-failed', doorOutcome: { reason: 'exit-3', summary: 'PREGATE_PR_NOT_OPEN pr=42009 state=MERGED' } })).toBe('door-failed/exit-3: PREGATE_PR_NOT_OPEN');
    expect(capsuleFailureClass({ commitReason: 'door-failed', doorOutcome: { reason: 'exit-1', summary: '❌ 없는 칸: WORK-NEXT-TIMEOUT' } })).toBe('door-failed/exit-1: 없는 칸');
    expect(capsuleFailureClass({ commitReason: 'door-failed', doorOutcome: { reason: 'exit-1', summary: 'PR 41249: r5 상한 초과 리뷰는 OP traffic.json …' } })).toBe('door-failed/exit-1: 상한 초과');
    expect(capsuleFailureClass({ commitReason: 'door-failed', doorOutcome: { summary: 'review slot unavailable: already-reviewing' } })).toBe('door-failed: already-reviewing');
  });
  test('top classes, most frequent first · signed receipts are not failures', () => {
    expect(capsuleCauseLine([R401, R401, RDELTA, ROK, RTALLY, R401], 2)).toBe('door-failed/exit-1: 401 ×3 · door-failed/exit-1 ×1');
  });
});

describe('scale organ run (the dispatch writes it every run)', () => {
  test('signed capsules = the act', () => {
    const f = scaleOrganRun({ at: T0.toISOString(), executed: 12, signed: 1, failed: 11, queued: 171, receipts: [R401], causesTop: 3 });
    expect(f.declined).toBeNull();
    expect(f.acted).toEqual([{ target: `run@${T0.toISOString()}`, ok: true, line: '캡슐 서명 1/12 · 실패 11 · 대기 171' }]);
  });
  test('ran but signed 0 = a decline naming the failure classes (never silence)', () => {
    const f = scaleOrganRun({ at: T0.toISOString(), executed: 12, signed: 0, failed: 12, queued: 138, receipts: [RDELTA, RDELTA, R401], causesTop: 3 });
    expect(f.acted).toEqual([]);
    expect(f.declined).toBe('캡슐 12 돌았고 서명 0 — door-failed/exit-2: delta-diff-unavailable ×2 · door-failed/exit-1: 401 ×1');
  });
  test('queue waiting with no capsule = a decline · nothing waiting = nothing to decline', () => {
    expect(scaleOrganRun({ at: T0.toISOString(), executed: 0, signed: 0, failed: 0, queued: 5, receipts: [], causesTop: 3 }).declined).toBe('대기 5 인데 띄운 캡슐 0 (호스트 방·예산·리뷰 cap 거절)');
    expect(scaleOrganRun({ at: T0.toISOString(), executed: 0, signed: 0, failed: 0, queued: 0, receipts: [], causesTop: 3 }).declined).toBeNull();
  });
});

// ── the listed body (judge-butler) ─────────────────────────────────────────────────────────────────────────────
const SPEC: ElanResidentSpec = {
  selfCheck: { afterMin: 30 },
  brain: { model: 'brain-high', perHourMax: 2, timeoutSec: 90, picksMax: 1 },
  contract: { organs: { greens_per_hour: ['capsule-scale'], judge_capsule_success_ratio: ['capsule-scale'] },
    graphOrgans: { 'capsule-scale': { graph: 'judge-butler', file: CAPSULE_ORGAN_FILE } }, silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR' },
};
const KPIS: AgentKpi[] = [
  { name: 'greens_per_hour', dir: 'at_least', target: 10, unit: '/h', ref: null, from: 'kpi.greensLastHour' },
  { name: 'judge_capsule_success_ratio', dir: 'at_least', target: 0.8, unit: '비율', ref: null, from: 'successRatio', fromFile: 'last-scale.json' },
];

function world() {
  const root = mkdtempSync(join(tmpdir(), 'elan-declared-'));
  const home = join(root, 'loop-agents', 'judge-butler'); mkdirSync(home, { recursive: true });
  const files: ElanContractFile[] = []; const missing: MissingOrganRow[] = []; const posted: string[] = [];
  const deps: ElanOrganDeps = { agentId: 'judge-butler', existence: '판정 집사', brain: () => null,
    contract: { write: f => files.push(f), missing: r => missing.push(r) }, build: () => null };
  return { root, home, files, missing, posted, deps };
}
const tickFiles = (home: string, now: Date, greens: number, ratio: number) => {
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpi: { greensLastHour: greens } }));
  writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ at: now.toISOString(), successRatio: ratio }));
};
const pass = (w: ReturnType<typeof world>, now: Date) => runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: w.root, home: w.home, now,
  spec: SPEC, kpis: KPIS, actions: ['mail', 'escalate-l0'], ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: 60, deps: w.deps, post: (k, to) => w.posted.push(`${to} ${k}`) });

describe('listed Elan pass (judge-butler path)', () => {
  test('capsules fail → the breach names the missing organ with the failure class — no silence, no blind', async () => {
    const w = world();
    tickFiles(w.home, T0, 2, 0.02);
    writeScaleOrganFile(w.home, scaleOrganRun({ at: T0.toISOString(), executed: 12, signed: 0, failed: 12, queued: 171, receipts: [R401, R401], causesTop: 3 }));
    await pass(w, T0);
    const c = w.files.at(-1)!;
    expect(c.kpi.silence).toBe(0);
    expect(c.kpi.blind).toBe(0);
    expect(c.records.filter(r => r.kind === 'missing-organ').map(r => (r as { kpi: string; organ: string; why: string })).map(r => `${r.kpi} ${r.organ} ${r.why}`)).toEqual([
      'greens_per_hour capsule-scale organ could not act: 캡슐 12 돌았고 서명 0 — door-failed/exit-1: 401 ×2',
      'judge_capsule_success_ratio capsule-scale organ could not act: 캡슐 12 돌았고 서명 0 — door-failed/exit-1: 401 ×2',
    ]);
    expect(w.missing.map(r => r.organ)).toContain('capsule-scale');
  });

  test('a signing run is one act — the next pass without a new run says why (no silence) · past maxAgeMin the reader declines', async () => {
    const w = world();
    tickFiles(w.home, T0, 2, 0.5);
    writeScaleOrganFile(w.home, scaleOrganRun({ at: T0.toISOString(), executed: 4, signed: 2, failed: 2, queued: 3, receipts: [], causesTop: 3 }));
    await pass(w, T0);
    expect(w.files.at(-1)!.records.filter(r => r.kind === 'action').length).toBe(2);
    await pass(w, at(5));
    const second = w.files.at(-1)!;
    expect(second.records.filter(r => r.kind === 'action').length).toBe(0);
    expect(second.kpi.silence).toBe(0);
    expect(second.records.filter(r => r.kind === 'missing-organ').map(r => (r as { why: string }).why)).toEqual([
      `organ could not act: 마지막 런 ${T0.toISOString()} 은 이미 보고됨 — 다음 런 대기`, `organ could not act: 마지막 런 ${T0.toISOString()} 은 이미 보고됨 — 다음 런 대기`]);
    tickFiles(w.home, at(61), 2, 0.5);
    await pass(w, at(61));
    const late = w.files.at(-1)!;
    expect(late.kpi.silence).toBe(0);
    expect(late.records.filter(r => r.kind === 'missing-organ').map(r => (r as { why: string }).why)).toEqual([
      'organ could not act: graph judge-butler last ran 61m ago > 60m', 'organ could not act: graph judge-butler last ran 61m ago > 60m']);
  });

  test('a pass that throws before the contract returns does not consume the run (reported again next pass)', async () => {
    const w = world();
    tickFiles(w.home, T0, 2, 0.5);
    writeScaleOrganFile(w.home, scaleOrganRun({ at: T0.toISOString(), executed: 4, signed: 2, failed: 2, queued: 3, receipts: [], causesTop: 3 }));
    const blocker = join(w.root, 'not-a-dir'); writeFileSync(blocker, 'x'); // the organ state cannot be written under a file
    await expect(runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: blocker, home: w.home, now: T0,
      spec: SPEC, kpis: KPIS, actions: [], ran: [], maxAgeMin: 60, deps: w.deps })).rejects.toThrow();
    await pass(w, at(1));
    expect(w.files.at(-1)!.records.filter(r => r.kind === 'action').length).toBe(2);
  });

  test('a contract KPI missing from kpis[] is reported unobservable with its reason (never dropped)', async () => {
    const w = world();
    const spec: ElanResidentSpec = { ...SPEC, contract: { ...SPEC.contract!, organs: { ...SPEC.contract!.organs, judge_queue_median_wait: ['capsule-scale'] } } };
    tickFiles(w.home, T0, 2, 0.02);
    await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: w.root, home: w.home, now: T0,
      spec, kpis: KPIS, actions: [], ran: [], maxAgeMin: 60, deps: w.deps });
    expect(w.files.at(-1)!.records.find(r => r.kind === 'unobservable' && (r as { kpi: string }).kpi === 'judge_queue_median_wait')).toEqual(
      { kind: 'unobservable', kpi: 'judge_queue_median_wait', reason: 'elan.contract.organs.judge_queue_median_wait 는 agent.yaml kpis[] 에 없다 — 읽을 KPI 선언 없음' });
  });

  test('a stale KPI file is unobservable with its reason (not blind)', async () => {
    const w = world();
    tickFiles(w.home, T0, 2, 0.02);
    await pass(w, at(90));
    const c = w.files.at(-1)!;
    expect(c.kpi.blind).toBe(0);
    expect(c.records.filter(r => r.kind === 'unobservable').map(r => (r as { kpi: string }).kpi).sort()).toEqual(['elan_build_stale_min', 'greens_per_hour', 'judge_capsule_success_ratio']); // build = null in the test runtime
  });

  test('brain unavailable + breach past self_check.after_min → one L0 incident, rules unchanged, no picks', async () => {
    const w = world();
    tickFiles(w.home, T0, 2, 0.02);
    const r0 = await pass(w, T0);
    expect(r0?.incidents).toEqual([]);
    tickFiles(w.home, at(31), 2, 0.02);
    const r1 = await pass(w, at(31));
    expect(r1?.picks).toEqual([]);
    expect(r1?.incidents).toEqual(['elan-contradiction:judge-butler:acted-0']);
    expect(w.posted).toEqual(['OP elan-contradiction:judge-butler:acted-0:2026-12-06']);
    expect(r1?.facts.some(f => f.includes('두뇌 막힘(brain-high 없음)'))).toBe(true);
    const st = JSON.parse(readFileSync(join(w.home, 'elan-state.json'), 'utf8')) as { marks: Record<string, string> };
    expect(st.marks['elan:since']).toBe(T0.toISOString());
  });
});

// ── the supervisorTick body (review-loop) ─────────────────────────────────────────────────────────────────────
describe('withDeclaredOrgans (review-loop path)', () => {
  test('fills contract KPIs the body did not report and turns a graph organ run into an act', async () => {
    const w = world();
    writeFileSync(join(w.home, 'last-scale.json'), JSON.stringify({ at: T0.toISOString(), successRatio: 0 }));
    writeScaleOrganFile(w.home, scaleOrganRun({ at: T0.toISOString(), executed: 12, signed: 0, failed: 12, queued: 138, receipts: [RDELTA], causesTop: 3 }));
    const spec: ElanResidentSpec = { ...SPEC, contract: { ...SPEC.contract!, organs: { review_waiting: ['review'], judge_capsule_success_ratio: ['capsule-scale'] } } };
    const inner: AgentBody = { observe: () => ({ kpi: 40, subjects: [], facts: ['body'] }), plan: () => [], actions: { review: { describe: 'review', run: () => ({ ok: true, line: '' }) } } };
    const body = withDeclaredOrgans(inner, spec, { kpis: KPIS, home: w.home, maxAgeMin: 60 });
    expect(Object.keys(body.actions).sort()).toEqual(['capsule-scale', 'review']);
    const state = { acted: {} as Record<string, string>, marks: {} };
    const ctx = { now: T0, state, card: { kpi: { name: 'review_waiting', dir: 'at_most', target: 0 } } } as unknown as BodyCtx;
    const obs = await body.observe(ctx) as ElanObservation;
    expect(obs.elan?.kpis?.map(k => `${k.name} ${k.reading?.kind === 'value' ? k.reading.value : '?'}`)).toEqual(['judge_capsule_success_ratio 0']);
    expect(obs.elan?.declined).toEqual({ 'capsule-scale': '캡슐 12 돌았고 서명 0 — door-failed/exit-2: delta-diff-unavailable ×1' });
    expect(obs.facts).toEqual(['body', '엘란 기관 capsule-scale 못 함 — 캡슐 12 돌았고 서명 0 — door-failed/exit-2: delta-diff-unavailable ×1']);
    expect(state.acted).toEqual({});
  });

  test('graph organ choices propagate into runListedElan brain table and prevent missing-organ naming', async () => {
    const w = world();
    const prompts: string[] = [];
    const deps: ElanOrganDeps = {
      ...w.deps,
      brain: () => ({
        async complete(_sys, user) {
          prompts.push(user);
          return {
            model: 'fake',
            text: JSON.stringify({ picks: [{ action: 'yellow-green-judge', target: 'CELL-1', why: 'sign' }], missing: [] }),
          };
        },
      }),
    };
    const spec: ElanResidentSpec = {
      ...SPEC,
      contract: {
        ...SPEC.contract!,
        organs: { greens_per_hour: ['yellow-green-judge', 'capsule-scale'], judge_capsule_success_ratio: ['capsule-scale'] },
        graphOrgans: { ...SPEC.contract!.graphOrgans!, 'yellow-green-judge': { graph: 'judge-butler', file: 'organs/yellow-green-judge.json' } },
      },
    };
    const writeYgj = (t: Date) => {
      mkdirSync(join(w.home, 'organs'), { recursive: true });
      writeFileSync(join(w.home, 'organs', 'yellow-green-judge.json'), JSON.stringify({
        at: t.toISOString(),
        graph: 'yellow-green.judge',
        acted: [],
        declined: 'REVIEW-LOOP review_waiting=17',
        choices: [{ action: 'yellow-green-judge', target: 'CELL-1', why: '완료 조건 충족 노랑 칸 초록 서명' }],
      }));
    };
    tickFiles(w.home, T0, 0, 0.9);
    writeYgj(T0);
    await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: w.root, home: w.home, now: T0, spec, kpis: KPIS, actions: ['yellow-green-judge'], ran: [], maxAgeMin: 60, deps });
    tickFiles(w.home, at(35), 0, 0.9);
    writeYgj(at(35));
    const res = await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: w.root, home: w.home, now: at(35), spec, kpis: KPIS, actions: ['yellow-green-judge'], ran: [], maxAgeMin: 60, deps });
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain('- yellow-green-judge CELL-1 — 완료 조건 충족 노랑 칸 초록 서명');
    expect(res?.picks).toEqual(['yellow-green-judge CELL-1']);
  });
});
