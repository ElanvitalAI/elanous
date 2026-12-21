// RUN-DOCTOR-HAND-STALL-OWNER sim scene (시험 우주 · 합성 손 10): approval 2 (one safe temp delete · one protected-root delete) ·
// external decision 3 (DSP 2 · OP 1) · silent 1 · working 4 → the board numbers in the run-doctor facts and the doctor's actions:
// exactly one OP receipt (after the re-check) · no keys into any approval pane · deadline cards to DSP×2 · OP×2 (decision 1 +
// unsafe approval 1) · DSP×1 for the silent hand · every action one ledger row. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readHandStallPolicy, type ApprovalRequest, type HandView } from '../../kit/hand-stall/index.js';
import { loadCard } from '../card.js';
import { withPolicies } from '../policy-context.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import { tickAgent, type AgentPorts } from '../runtime.js';
import { collectLoopView, loadLoopViewPolicy } from '../v3/loop-view.js';
import { createBody, type HandStallRow, type RunDoctorDeps } from './run-doctor.js';

const T0 = Date.parse('2026-12-01T11:00:00Z');
const min = (m: number): number => T0 - m * 60_000;

function scene() {
  const safeReq: ApprovalRequest = { mailId: 9001, seat: 'HAND-13', command: 'T=/tmp/hand13-x && ls "$T" && rm -rf "$T"', reason: 'destructive: recursive rm outside temp dirs ($T)', atMs: min(2) };
  const unsafeReq: ApprovalRequest = { mailId: 9002, seat: 'HAND-02', command: 'rm -rf /srv/data', reason: 'destructive: rm of a protected root /srv/data', atMs: min(7) };
  const views: HandView[] = [
    { seat: 'HAND-13', address: 'node-a:w/t/p13', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: min(2) }, approval: safeReq },
    { seat: 'HAND-02', address: 'node-a:w/t/p02', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: min(7) }, approval: unsafeReq },
    { seat: 'HAND-16', address: 'node-a:w/t/p16', activity: 'idle', hand: { id: 7101, owner: 'DSP', sinceMs: min(25) } },
    { seat: 'HAND-14', address: 'node-a:w/t/p14', activity: 'idle', hand: { id: 7102, owner: 'DSP', sinceMs: min(15) } },
    { seat: 'HAND-09', address: 'node-a:w/t/p09', activity: 'idle', hand: { id: 7103, owner: 'OP', sinceMs: min(12) } },
    { seat: 'HAND-05', address: 'node-a:w/t/p05', status: { state: 'WORKING', since: min(40) }, activity: 'working', lastOutputAtMs: min(21) },
    { seat: 'HAND-11', address: 'node-a:w/t/p11', status: { state: 'WORKING', since: min(5) }, activity: 'working', lastOutputAtMs: min(0) },
    { seat: 'HAND-15', address: 'node-a:w/t/p15', status: { state: 'WORKING', since: min(8) }, activity: 'working', lastOutputAtMs: min(1) },
    { seat: 'HAND-AGY-4', address: 'node-a:w/t/a4', activity: 'working', lastOutputAtMs: min(0) },
    { seat: 'HAND-AGY-5', address: 'node-a:w/t/a5', activity: 'working', lastOutputAtMs: min(3) },
  ];
  const receipts: Array<{ mailId: number; rule: string }> = []; const rechecks: number[] = []; const typed: Array<{ address: string; text: string }> = [];
  const cards: Array<{ key: string; to: string; body: string }> = []; const ledger: HandStallRow[] = [];
  const deps: RunDoctorDeps = {
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['node-b'], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
    continueHand: async (address, text) => { typed.push({ address, text }); return { ok: true, line: 'sent' }; },
    handStall: {
      policy: () => readHandStallPolicy(),
      views: async () => views,
      recheck: async (req) => { rechecks.push(req.mailId); return { ok: true, why: '대기 중' }; },
      approve: async (req, rule) => { receipts.push({ mailId: req.mailId, rule }); return { ok: true, line: `#${req.mailId} accepted` }; },
      post: (key, to, body) => { if (cards.some(c => c.key === key)) return null; cards.push({ key, to, body }); return 500 + cards.length; },
      record: row => { ledger.push(row); },
    },
  };
  return { deps, receipts, rechecks, typed, cards, ledger };
}

describe('sim scene: 10 hands — approval 2 · decision 3 · silent 1 · working 4', () => {
  test('board numbers in the facts · one safe receipt · no keys into approvals · deadline cards · ledger rows', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rd-stall-'));
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const posts: string[] = [];
    const ports: AgentPorts = { memory, post(key) { posts.push(key); return 1; }, beat: () => {}, speak: () => {}, llm: null };
    const w = scene();
    const body = createBody({ stateRoot: root, card }, w.deps);
    const obs = await withPolicies(card.policies, async () => body.observe({ now: new Date(T0), card, state: memory.readState(), recall: null, level: 'live' }));
    expect(obs.facts).toContain('손 10 — 진행 4 · 승인 창 2 · pregate 0 · 착지 0 · 판정/리뷰 0 · 외부 결정 3(DSP 2·OP 1) · 의존 0 · 무출력 1 · 유휴 0(일감 있음 0)');
    expect(obs.subjects.filter(s => s.id.startsWith('stall:')).map(s => s.id).sort()).toEqual(['stall:HAND-02', 'stall:HAND-05', 'stall:HAND-09', 'stall:HAND-13', 'stall:HAND-14', 'stall:HAND-16']);

    // max_per_tick 4: repairs first (the safe approval), the cards spill into the next 5-minute look
    const r = await tickAgent(card, body, ports, new Date(T0));
    expect(r.acted.length).toBe(4);
    await tickAgent(card, body, ports, new Date(T0 + 60_000));
    // ① the safe temp delete: re-checked, then OP's receipt — the unsafe one never
    expect(w.rechecks).toEqual([9001]);
    expect(w.receipts).toEqual([{ mailId: 9001, rule: 'temp-vars(T)' }]);
    // ② no key or line into an approval pane (the door is the receipt)
    expect(w.typed.filter(t => t.address === 'node-a:w/t/p13' || t.address === 'node-a:w/t/p02')).toEqual([]);
    // ③ deadline cards: DSP ×2 (HAND-16 25m · HAND-14 15m) · OP ×2 (HAND-09 12m · HAND-02 unsafe approval 7m) · DSP for silent HAND-05
    expect(w.cards.map(c => `${c.to}:${c.key.split(':')[1]}`).sort()).toEqual(['DSP:HAND-05', 'DSP:HAND-14', 'DSP:HAND-16', 'OP:HAND-02', 'OP:HAND-09']);
    expect(w.cards.find(c => c.key.includes('HAND-16'))!.body.startsWith('[RUN-DOCTOR · 멈춘 손 기한] HAND-16 가 ⏳ 외부 결정 대기 25분 — ✋ #7101\n기한 2026-12-01T11:30:00.000Z')).toBe(true);
    // ④ every action is one ledger row (1 approve + 5 cards)
    expect(w.ledger.map(l => `${l.action}:${l.seat}:${l.ok}`).sort()).toEqual(['deadline-card:HAND-02:true', 'deadline-card:HAND-05:true', 'deadline-card:HAND-09:true', 'deadline-card:HAND-14:true', 'deadline-card:HAND-16:true', 'safe-approve:HAND-13:true']);
    expect(r.acted.filter(a => a.startsWith('safe-approve:')).length).toBe(1);

    // ⑤ the next tick does not repeat a step for the same wait
    await tickAgent(card, body, ports, new Date(T0 + 2 * 60_000));
    expect(w.receipts.length).toBe(1);
    expect(w.cards.length).toBe(5);
  });

  test('re-check fails (the window closed) → no receipt, a ledger row says why', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rd-stall2-'));
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const w = scene();
    w.deps.handStall = { ...w.deps.handStall!, recheck: async () => ({ ok: false, why: '자리 상태 WORKING — 승인 창이 이미 닫혔다' }) };
    const rep = await tickAgent(card, createBody({ stateRoot: root, card }, w.deps), ports, new Date(T0));
    expect(rep.acted.some(a => a.startsWith('safe-approve:'))).toBe(false);
    expect(w.receipts).toEqual([]);
    expect(w.ledger.find(l => l.action === 'safe-approve')).toMatchObject({ seat: 'HAND-13', ok: false, line: 'HAND-13 #9001 재확인 실패 — 자리 상태 WORKING — 승인 창이 이미 닫혔다 · 영수 안 함' });
  });

  test('3 concurrent waits (approval · judge · GUARDIAN maintenance host) → loop-view KPIs · restart persistence · escalation · zero over-10m after resolution', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rd-stall-three-'));
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const safeReq: ApprovalRequest = { mailId: 9201, seat: 'HAND-01', command: 'T=/tmp/rd-3 && rm -rf "$T"', reason: 'destructive: recursive rm outside temp dirs ($T)', atMs: min(2) };
    let currentViews: HandView[] = [
      { seat: 'HAND-01', address: 'node-a:w/t/p01', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: min(2) }, approval: safeReq },
      { seat: 'HAND-02', address: 'node-a:w/t/p02', activity: 'idle', hand: { id: 7201, owner: 'JUD', sinceMs: min(12) } },
      { seat: 'HAND-03', address: 'node-a:w/t/p03', activity: 'idle', block: { cell: 'HOST-MAINT', on: 'GUARDIAN', sinceMs: min(12) } },
    ];
    const receipts: number[] = [];
    const typed: string[] = [];
    const cards: Array<{ key: string; to: string; body: string }> = [];
    const ledger: HandStallRow[] = [];
    const kpiFile = join(agentHome(root, card.id), 'hand-stall-kpi.json');
    const deps: RunDoctorDeps = {
      redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['node-b'], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
      continueHand: async (address) => { typed.push(address); return { ok: true, line: 'sent' }; },
      handStall: {
        policy: () => readHandStallPolicy(),
        views: async () => currentViews,
        recheck: async () => ({ ok: true, why: '대기 중' }),
        approve: async (req) => { receipts.push(req.mailId); return { ok: true, line: `#${req.mailId} accepted` }; },
        post: (key, to, body) => { if (cards.some(c => c.key === key)) return null; cards.push({ key, to, body }); return 600 + cards.length; },
        record: row => { ledger.push(row); },
        recordKpi: row => { mkdirSync(agentHome(root, card.id), { recursive: true }); writeFileSync(kpiFile, `${JSON.stringify(row)}\n`); return { ok: true, line: `hand-stall-kpi p50=${row.p50Min ?? '?'}m over10=${row.over10 ?? '?'} total=${row.total ?? '?'}` }; },
      },
    };
    const body1 = createBody({ stateRoot: root, card }, deps);
    await tickAgent(card, body1, ports, new Date(T0));
    expect(receipts).toEqual([9201]);
    expect(typed.sort()).toEqual(['node-a:w/t/p02', 'node-a:w/t/p03']);
    await tickAgent(card, body1, ports, new Date(T0 + 60_000));
    expect(cards.map(c => `${c.to}:${c.key.split(':')[1]}`)).toEqual(['GUARDIAN:HAND-03']);
    const kpiJson = JSON.parse(readFileSync(kpiFile, 'utf8')) as { p50Min: number; over10: number; total: number };
    expect([kpiJson.p50Min, kpiJson.over10, kpiJson.total]).toEqual([13, 2, 3]);
    const view = collectLoopView({ cardsRoot: resolve(import.meta.dir, '../../../graphs/loop-agents'), stateRoot: root, target: 'run-doctor', now: new Date(T0 + 60_000), policy: loadLoopViewPolicy() });
    expect(view.kpis.map(k => k.line)).toEqual([
      're_success_ratio 1 비율 (목표 ≥ 0.5) 충족',
      'hand_stall_p50_min 13 분 (목표 ≤ 10) 위반',
      'stalled_hands_over_10m 2 손 (목표 ≤ 0) 위반',
      // RUN-DOCTOR-FULL-ELAN KPIs — read from the same hand-stall-kpi.json (never «?» while the views read)
      'hands_stalled_min 13 분 (목표 ≤ 15) 충족',
      'stall_to_resolve_p50 13 분 (목표 ≤ 15) 충족',
      'hands_idle_with_work 0 손 (목표 ≤ 0) 충족',
      'stuck_hand_reap_minutes ? minutes (p90) (목표 ≤ 20) 모름',
      'stuck_hands_open ? overdue hands (목표 ≤ 0) 모름',
      'heal_success_ratio ? ratio (목표 ≥ 0.9) 모름',
      'harvested_commit_ratio ? ratio (목표 ≥ 1) 모름',
    ]);
    const body2 = createBody({ stateRoot: root, card }, deps);
    await tickAgent(card, body2, ports, new Date(T0 + 5 * 60_000));
    expect(cards.filter(c => c.to === 'GUARDIAN' && c.key.includes('HAND-03')).length).toBe(1);
    await tickAgent(card, body2, ports, new Date(T0 + 35 * 60_000));
    expect(cards.some(c => c.to === 'OP' && c.key.includes('HAND-03') && c.key.endsWith(':escalate'))).toBe(true);
    expect(ledger.some(l => l.action === 'escalate-stall' && l.seat === 'HAND-03' && l.ok)).toBe(true);
    // Operational resolution: 0 over-10m stalled hands
    const TRes = T0 + 40 * 60_000;
    currentViews = [
      { seat: 'HAND-01', address: 'node-a:w/t/p01', status: { state: 'WORKING', since: T0 }, activity: 'working', lastOutputAtMs: TRes - 30_000 },
      { seat: 'HAND-02', address: 'node-a:w/t/p02', status: { state: 'WORKING', since: T0 }, activity: 'working', lastOutputAtMs: TRes - 30_000 },
      { seat: 'HAND-03', address: 'node-a:w/t/p03', status: { state: 'WORKING', since: T0 }, activity: 'working', lastOutputAtMs: TRes - 30_000 },
    ];
    await tickAgent(card, body2, ports, new Date(TRes));
    expect(JSON.parse(readFileSync(kpiFile, 'utf8'))).toMatchObject({ p50Min: 0, over10: 0, total: 0 });
  });

  test('failure paths: dump read failure → unknown KPI & 0 actions · receipt write failure → ok=false & no success mark', async () => {
    const root1 = mkdtempSync(join(tmpdir(), 'rd-stall-fail1-'));
    const card = loadCard('run-doctor');
    const mem1 = fileAgentMemory(root1, card.id, card.supervisor);
    const ports1: AgentPorts = { memory: mem1, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const kpiRows: Array<{ p50Min: number | null; over10: number | null }> = [];
    const w1 = scene();
    w1.deps.handStall = {
      ...w1.deps.handStall!,
      views: async () => null,
      recordKpi: row => { kpiRows.push({ p50Min: row.p50Min, over10: row.over10 }); return { ok: true, line: 'hand-stall-kpi p50=?m over10=? total=?' }; },
    };
    const body1 = createBody({ stateRoot: root1, card }, w1.deps);
    const obs1 = await withPolicies(card.policies, async () => body1.observe({ now: new Date(T0), card, state: mem1.readState(), recall: null, level: 'live' }));
    expect(obs1.facts).toContain('손 상태 읽기 실패(모름)');
    expect(kpiRows).toEqual([{ p50Min: null, over10: null }]);
    const rep1 = await tickAgent(card, body1, ports1, new Date(T0));
    expect(rep1.acted).toEqual([]);
    expect(w1.receipts).toEqual([]);

    const root2 = mkdtempSync(join(tmpdir(), 'rd-stall-fail2-'));
    const mem2 = fileAgentMemory(root2, card.id, card.supervisor);
    const ports2: AgentPorts = { memory: mem2, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const w2 = scene();
    w2.deps.handStall = {
      ...w2.deps.handStall!,
      approve: async (req) => ({ ok: false, line: `#${req.mailId} 영수 쓰기 실패 — EIO` }),
    };
    const rep2 = await tickAgent(card, createBody({ stateRoot: root2, card }, w2.deps), ports2, new Date(T0));
    expect(rep2.acted.some(a => a.startsWith('safe-approve:'))).toBe(false);
    expect(w2.ledger.find(l => l.action === 'safe-approve')).toMatchObject({ seat: 'HAND-13', ok: false, line: '#9001 영수 쓰기 실패 — EIO' });
    expect(Object.keys(mem2.readState().marks ?? {}).some(k => k.includes('HAND-13') && k.includes('safe-approve'))).toBe(false);

    // Receipt ledger throw (ENOSPC) fails closed: no action succeeds, no mark persisted, 0 success receipts recorded
    const root3 = mkdtempSync(join(tmpdir(), 'rd-stall-fail3-'));
    const mem3 = fileAgentMemory(root3, card.id, card.supervisor);
    const ports3: AgentPorts = { memory: mem3, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const w3 = scene();
    w3.deps.handStall = {
      ...w3.deps.handStall!,
      record: () => {
        throw new Error('ENOSPC: receipt ledger write failed');
      },
    };
    const rep3 = await tickAgent(card, createBody({ stateRoot: root3, card }, w3.deps), ports3, new Date(T0));
    expect(rep3.acted).toEqual([]);
    expect(w3.ledger).toEqual([]);
    // no success mark (`stall:…`) — the Elan's own bookkeeping (elan:resolve · first-seen clocks) is not a success mark
    expect(Object.keys(mem3.readState().marks ?? {}).filter(k => k.startsWith('stall:'))).toEqual([]);
  });
});
