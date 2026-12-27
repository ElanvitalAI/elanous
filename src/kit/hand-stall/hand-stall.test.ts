// RUN-DOCTOR-HAND-STALL-OWNER — kit/hand-stall pure verdicts. Expected values are independent literals (rule 11): the labels,
// lines and minutes below are typed out, never built from the policy or the functions under test.
import { describe, expect, test } from 'bun:test';
import { approvalVerdict, classifyHand, deadlineCardBody, handStallSummary, idleNudgeKey, readHandStallPolicy, stallMarkKey, stallStep, tempVariables, type HandView } from './index.js';
import { handStallCandidates, parseApprovalRequest } from './live.js';
import { discoverWorkers } from '../elan-resident/discovery.js';
import { buildWorkerCensus } from '../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../worker/profile.js';
import { answersByBlock, type BlockAnswerRow } from '../work-pull/block-answers.js';

const P = readHandStallPolicy();
const NOW = Date.parse('2026-12-01T11:00:00Z');
const min = (m: number): number => NOW - m * 60_000;
const v = (seat: string, extra: Partial<HandView>): HandView => ({ seat, address: `h:w/t/${seat.toLowerCase()}`, host: 'node-a', ...extra });

test('remote WIP sync is immediate; three separate ten-minute reminders precede DSP', () => {
  const s = classifyHand(v('HAND-18', { status: { state: 'BLOCKED', reason: 'NO_WORK', since: NOW }, activity: 'blocked', ledger: { heldCells: ['CELL-A'] } }), NOW, P)!;
  const marks: Record<string, string> = {};
  expect(stallStep(s, NOW, P, marks)?.action).toBe('retarget-hand');
  marks[idleNudgeKey(s, 0)] = new Date(NOW).toISOString();
  for (let n = 1; n <= 3; n++) {
    expect(stallStep(s, NOW + (n * 10 - 1) * 60_000, P, marks)).toBeNull();
    expect(stallStep(s, NOW + n * 10 * 60_000, P, marks)?.action).toBe('retarget-hand');
    marks[idleNudgeKey(s, n)] = new Date(NOW + n * 10 * 60_000).toISOString();
  }
  expect(stallStep(s, NOW + 39 * 60_000, P, marks)).toBeNull();
  expect(stallStep(s, NOW + 40 * 60_000, P, marks)).toMatchObject({ action: 'deadline-card', to: 'DSP' });
  marks[stallMarkKey(s, 'deadline-card')] = new Date(NOW + 40 * 60_000).toISOString();
  expect(stallStep(s, NOW + 50 * 60_000, P, marks)).toBeNull();
});

describe('classifyHand — 9 kinds from structured signals first', () => {
  test('working: WORKING with output 2 min ago', () => {
    const s = classifyHand(v('HAND-11', { status: { state: 'WORKING', since: min(5) }, activity: 'working', lastOutputAtMs: min(2) }), NOW, P)!;
    expect([s.kind, s.source, s.why]).toEqual(['working', 'clock', '출력 2분 전']);
  });
  test('approval: WAITING_APPROVAL code · owner OP · minutes from the request mail', () => {
    const s = classifyHand(v('HAND-02', { status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: min(4) }, approval: { mailId: 900, seat: 'HAND-02', command: 'ls', reason: 'x', atMs: min(6) } }), NOW, P)!;
    expect([s.kind, s.owner, s.minutes, s.source]).toEqual(['approval', 'OP', 6, 'status']);
  });
  test('pregate: screen fragments while the turn spins (last resort)', () => {
    const screen = '⏳ Waiting for process shell-mx4 (pid 35848, pregate 41492 node-b)\n⠙ Working on 3 1 (9m 15s • esc to interrupt)\n❯ ';
    const s = classifyHand(v('HAND-03', { status: { state: 'WORKING', since: min(9) }, activity: 'working', lastOutputAtMs: min(0), screen }), NOW, P)!;
    expect([s.kind, s.owner, s.source]).toEqual(['pregate', 'RES', 'screen']);
  });
  test('landing: ✋ to TRAIN-MANAGER on an idle hand', () => {
    const s = classifyHand(v('HAND-07', { status: { state: 'IDLE', since: min(12) }, activity: 'idle', hand: { id: 7001, owner: 'TRAIN-MANAGER', sinceMs: min(20) } }), NOW, P)!;
    expect([s.kind, s.owner, s.minutes, s.source]).toEqual(['landing', 'TRAIN-MANAGER', 20, 'hand']);
  });
  test('judge: work block of kind review', () => {
    const s = classifyHand(v('HAND-AGY-2', { activity: 'idle', block: { cell: 'MARKET-X', on: 'DSP', kind: 'review', sinceMs: min(11) } }), NOW, P)!;
    expect([s.kind, s.owner, s.why]).toEqual(['judge', 'DSP', 'block MARKET-X (review)']);
  });
  test('decision: ✋ to DSP (not a listed owner)', () => {
    const s = classifyHand(v('HAND-16', { activity: 'idle', hand: { id: 7002, owner: 'dsp', sinceMs: min(25) } }), NOW, P)!;
    expect([s.kind, s.owner, s.minutes]).toEqual(['decision', 'DSP', 25]);
  });
  test('dependency: BLOCKED DEPENDENCY_WAIT without a ✋ or block', () => {
    const s = classifyHand(v('HAND-14', { status: { state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', since: min(18) }, activity: 'blocked' }), NOW, P)!;
    expect([s.kind, s.minutes, s.source]).toEqual(['dependency', 18, 'reason']);
  });
  test('dependency: GUARDIAN maintenance host block and screen hint resolve within 10m ladder', () => {
    const b = classifyHand(v('HAND-03', { activity: 'idle', block: { cell: 'HOST-MAINT', on: 'GUARDIAN', sinceMs: min(12) } }), NOW, P)!;
    expect([b.kind, b.owner, b.minutes, b.source]).toEqual(['dependency', 'GUARDIAN', 12, 'block']);
    expect(stallStep(b, NOW, P, {})).toEqual({ action: 'retarget-hand', why: 'HAND-03 dependency 대기 12분 — 같은 손에 다른 일' });
    expect(stallStep(b, NOW, P, { [stallMarkKey(b, 'retarget-hand')]: new Date(min(2)).toISOString() })).toEqual({ action: 'deadline-card', to: 'GUARDIAN', why: 'HAND-03 dependency 대기 12분 — 주인 GUARDIAN 에 기한' });
    const h = classifyHand(v('HAND-04', { status: { state: 'WORKING', since: min(11) }, activity: 'working', lastOutputAtMs: min(0), screen: '정비 호스트 복구 대기 중' }), NOW, P)!;
    expect([h.kind, h.owner, h.source]).toEqual(['dependency', 'GUARDIAN', 'screen']);
  });
  test('silent: WORKING with no output for 22 min · owner DSP', () => {
    const s = classifyHand(v('HAND-05', { status: { state: 'WORKING', since: min(40) }, activity: 'working', lastOutputAtMs: min(22) }), NOW, P)!;
    expect([s.kind, s.minutes, s.owner, s.why]).toEqual(['silent', 22, 'DSP', '출력 22분 없음']);
  });
  test('idle with and without work · NO_WORK reads as idle without work', () => {
    expect(classifyHand(v('HAND-17', { activity: 'idle', hasWork: true }), NOW, P)!.hasWork).toBe(true);
    const none = classifyHand(v('HAND-18', { status: { state: 'BLOCKED', reason: 'NO_WORK', since: min(3) }, activity: 'blocked' }), NOW, P)!;
    expect([none.kind, none.hasWork]).toEqual(['idle', false]);
  });
  test('a working hand with fresh output keeps «working» even with an old ✋ (it pulled other work) · exited = null', () => {
    const s = classifyHand(v('HAND-14', { status: { state: 'WORKING', since: min(2) }, activity: 'working', lastOutputAtMs: min(1), hand: { id: 1, owner: 'DSP', sinceMs: min(60) } }), NOW, P)!;
    expect(s.kind).toBe('working');
    expect(classifyHand(v('HAND-99', { status: { state: 'EXITED' } }), NOW, P)).toBeNull();
  });
});

describe('handStallSummary — one summary line and one line per waiting hand', () => {
  test('counts and owners', () => {
    const stalls = [
      classifyHand(v('HAND-11', { activity: 'working', lastOutputAtMs: min(1) }), NOW, P)!,
      classifyHand(v('HAND-02', { status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: min(4) } }), NOW, P)!,
      classifyHand(v('HAND-16', { activity: 'idle', hand: { id: 2, owner: 'DSP', sinceMs: min(25) } }), NOW, P)!,
      classifyHand(v('HAND-21', { activity: 'idle', hasWork: true, status: { state: 'IDLE', since: min(3) } }), NOW, P)!,
    ];
    const s = handStallSummary(stalls, P);
    expect(s.summaryLine).toBe('손 4 — 진행 1 · 승인 창 1 · pregate 0 · 착지 0 · 판정/리뷰 0 · 외부 결정 1(DSP 1) · 의존 0 · 무출력 0 · 유휴 1(일감 있음 1)');
    expect(s.lines).toEqual([
      '⏳ 외부 결정 대기 · HAND-16 · 주인 DSP · 25분 · ✋ #2',
      '⏸ 승인 창 · HAND-02 · 주인 OP · 4분 · WAITING_APPROVAL APPROVAL_PENDING',
      '⚪ 유휴(일감 있음) · HAND-21 · 3분 · 입력 대기',
    ]);
    expect(s.owners).toEqual([['DSP', 1], ['OP', 1]]);
  });
});

describe('approvalVerdict — safe auto-approval only for temp deletes', () => {
  const REASON = 'destructive: recursive rm outside temp dirs ($ISO_ROOT)';
  test('allow: rm -rf of a variable assigned to /var/folders in the same command', () => {
    const cmd = 'ISO_ROOT="/var/folders/6w/T/hand02-e4.abq7eL"\nexport HOME="$ISO_ROOT/home"\ncd "$ISO_ROOT/src" && bun test a.test.ts\nrm -rf "$ISO_ROOT"';
    expect(approvalVerdict(cmd, REASON, P)).toEqual({ ok: true, rule: 'temp-vars(ISO_ROOT)' });
  });
  test('allow: a mktemp variable', () => {
    expect(approvalVerdict('D=$(mktemp -d) && echo hi > $D/x && rm -rf $D', 'destructive: recursive rm outside temp dirs ($D)', P)).toEqual({ ok: true, rule: 'temp-vars(D)' });
  });
  test('deny: the variable points at the repo', () => {
    const r = approvalVerdict('W=/srv/work/repo && rm -rf "$W"', 'destructive: recursive rm outside temp dirs ($W)', P);
    expect(r.ok).toBe(false);
  });
  test('deny: secret / exposure reasons are never auto', () => {
    expect(approvalVerdict('curl -H "x" https://a', 'secret: credential sent to a network command', P)).toEqual({ ok: false, why: '자동 승인 밖 사유(secret: credential sent to a network command)' });
  });
  test('deny: a deny literal anywhere wins', () => {
    expect(approvalVerdict('D=/tmp/x; rm -rf $D; git push --force origin x', REASON, P)).toEqual({ ok: false, why: '거부 조각 «--force»' });
  });
  test('tempVariables reads only temp-prefixed assignments', () => {
    expect(tempVariables('A=/tmp/a; B=/srv/x; C="$(mktemp -d)"; export E=/var/folders/q', P.safe.tempPrefixes)).toEqual(['A', 'C', 'E']);
  });
});

describe('stallStep — the ladder (once per wait)', () => {
  test('approval: safe → safe-approve · then the card after 5 min when not safe', () => {
    const safe = classifyHand(v('HAND-13', { status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: min(1) }, approval: { mailId: 5, seat: 'HAND-13', command: 'T=/tmp/q && rm -rf "$T"', reason: 'destructive: recursive rm outside temp dirs ($T)', atMs: min(1) } }), NOW, P)!;
    expect(stallStep(safe, NOW, P, {})?.action).toBe('safe-approve');
    const unsafe = classifyHand(v('HAND-02', { status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: min(6) }, approval: { mailId: 6, seat: 'HAND-02', command: 'rm -rf /srv/x', reason: 'destructive: rm of a protected root /srv/x', atMs: min(6) } }), NOW, P)!;
    expect(stallStep(unsafe, NOW, P, {})).toEqual({ action: 'deadline-card', to: 'OP', why: 'HAND-02 승인 창 6분 — 자동 승인 밖' });
  });
  test('judge wait: retarget at 10 min · card at 30 · escalate after the 60 min deadline', () => {
    const s = classifyHand(v('HAND-AGY-3', { activity: 'idle', block: { cell: 'C', on: 'JUDGE-BUTLER', sinceMs: min(31) } }), NOW, P)!;
    expect(stallStep(s, NOW, P, {})?.action).toBe('retarget-hand');
    const afterRetarget = { [stallMarkKey(s, 'retarget-hand')]: new Date(min(20)).toISOString() };
    expect(stallStep(s, NOW, P, afterRetarget)).toEqual({ action: 'deadline-card', to: 'JUDGE-BUTLER', why: 'HAND-AGY-3 judge 대기 31분 — 주인 JUDGE-BUTLER 에 기한' });
    const carded = { ...afterRetarget, [stallMarkKey(s, 'deadline-card')]: new Date(min(61)).toISOString() };
    expect(stallStep(s, NOW, P, carded)).toEqual({ action: 'escalate-stall', to: 'OP', why: 'HAND-AGY-3 judge — JUDGE-BUTLER 기한 60분 넘김' });
  });
  test('decision under 10 min waits · idle without work does nothing', () => {
    expect(stallStep(classifyHand(v('HAND-16', { activity: 'idle', hand: { id: 3, owner: 'DSP', sinceMs: min(4) } }), NOW, P)!, NOW, P, {})).toBeNull();
    expect(stallStep(classifyHand(v('HAND-20', { activity: 'idle', hasWork: false }), NOW, P)!, NOW, P, {})).toBeNull();
  });
  test('deadline card body names the owner door and the due time', () => {
    const s = classifyHand(v('HAND-16', { activity: 'idle', hand: { id: 3, owner: 'DSP', sinceMs: min(12) } }), NOW, P)!;
    expect(deadlineCardBody(s, NOW, P)).toBe('[RUN-DOCTOR · 멈춘 손 기한] HAND-16 가 ⏳ 외부 결정 대기 12분 — ✋ #3\n기한 2026-12-01T11:30:00.000Z · 넘기면 OP 로 올림 · 손 주소 h:w/t/hand-16');
  });
});

describe('parseApprovalRequest — the seat TUI request mail', () => {
  test('bash request → command and hold reason · graph request → null', () => {
    const body = '[승인 요청 · HAND-02] Bash · 큰 비가역 보류 (OP 확인이 필요한 유일한 경우) · 이유 destructive: recursive rm outside temp dirs ($ISO_ROOT)\n명령(비밀 가림): ISO_ROOT=/tmp/a\nrm -rf "$ISO_ROOT"\n명령 이름: rm · 감사 해시 sha256:ab\n답: eln msg receipt <이 우편 id> accepted --to OP';
    expect(parseApprovalRequest(41, 'hand-02', body, 1)).toEqual({ mailId: 41, seat: 'HAND-02', command: 'ISO_ROOT=/tmp/a\nrm -rf "$ISO_ROOT"', reason: 'destructive: recursive rm outside temp dirs ($ISO_ROOT)', atMs: 1 });
    expect(parseApprovalRequest(42, 'HAND-02', '[승인 요청 · HAND-02] 그래프 · 이유 graph approval\n명령(비밀 가림): x', 1)).toBeNull();
  });
});

describe('HAND-STALL-SKIP-ANSWERED-BLOCKS — a block with an answer row is no stall signal', () => {
  const bAt = '2026-12-01T10:20:00.000Z';
  const open = (over: { cell?: string; by?: string; at?: string }): { version: string; cell: string; by: string; on: string; at: string } =>
    ({ version: '0.4.3', cell: 'CELL-A', by: 'HAND-09', on: 'TC', at: bAt, ...over });
  const answered = (action: BlockAnswerRow['action'], over: { cell?: string; blockAt?: string; source?: BlockAnswerRow['source'] } = {}): BlockAnswerRow =>
    ({ op: 'answer', at: '2026-12-01T10:41:00.000Z', version: '0.4.3', cell: 'CELL-A', blockAt: bAt, on: 'TC', by: 'TC', pattern: 'manual', action, auto: false, source: 'work-answer', ...over });

  test('신원 (version·cell·blockAt) 일치 답변만 제외한다 — 재블록·다른 칸은 그대로 신호', async () => {
    const { blockSignalsBySeat } = await import('./live.js');
    const answers = answersByBlock([answered('proceed')]);
    expect(blockSignalsBySeat([open({})], answers).size).toBe(0);                                                        // 동일 신원 proceed 답변 = 신호 0건
    expect(blockSignalsBySeat([open({ at: '2026-12-01T10:55:00.000Z' })], answers).get('HAND-09')?.cell).toBe('CELL-A');  // 재블록(at 갱신) = 새 신원
    expect(blockSignalsBySeat([open({ cell: 'CELL-B' })], answers).get('HAND-09')?.cell).toBe('CELL-B');                   // 다른 칸 = 미답변
    expect(blockSignalsBySeat([open({})], answersByBlock([answered('proceed', { cell: 'CELL-B' })])).get('HAND-09')?.cell).toBe('CELL-A'); // 답이 다른 칸 것 = 이 칸은 미답변
    expect(blockSignalsBySeat([open({})], answersByBlock([answered('proceed', { source: 'block-door' })])).size).toBe(0); // block-door 출신 답변도 동일
  });

  test('답변된 손은 decision stall 아님(기한 카드 0건) — 미답변 open block 만 decision stall+기한 카드', async () => {
    const { blockSignalsBySeat } = await import('./live.js');
    const answers = answersByBlock([answered('proceed')]);
    const signals = blockSignalsBySeat([
      open({ cell: 'CELL-A', by: 'HAND-09', at: bAt }),                          // HAND-09 의 유일한 블록 = 답변됨
      open({ cell: 'CELL-C', by: 'HAND-19', at: '2026-12-01T10:30:00.000Z' }),   // 같은 답변 맵 위 미답변(다른 손)
      open({ cell: 'CELL-B', by: 'HAND-10', at: '2026-12-01T10:25:00.000Z' }),    // HAND-10 의 미답변 블록
    ], answers);
    expect(signals.has('HAND-09')).toBe(false);              // 답변된 블록만 있던 손 — 블록 신호 0건
    expect(signals.get('HAND-19')?.cell).toBe('CELL-C');      // 미답변 open block 은 그대로
    expect(signals.get('HAND-10')?.cell).toBe('CELL-B');
    // 답변돼 블록 신호가 사라진 손의 뷰(liveHandStall 은 이 맵으로 뷰를 조립) → decision 아님 · 카드 0건
    const done = classifyHand(v('HAND-09', { activity: 'idle' }), NOW, P)!;
    expect(done.kind).toBe('idle');
    expect(stallStep(done, NOW, P, {})).toBeNull();
    // 미답변 open block 을 가진 손 → decision stall + 기한 카드(on TC 는 owner_kinds 미등록 = 외부 결정)
    const waiting = classifyHand(v('HAND-10', { activity: 'idle', block: { cell: 'CELL-B', on: 'TC', sinceMs: min(31) } }), NOW, P)!;
    expect([waiting.kind, waiting.owner]).toEqual(['decision', 'TC']);
    expect(stallStep(waiting, NOW, P, {})).toEqual({ action: 'deadline-card', to: 'TC', why: 'HAND-10 decision 대기 31분 — 주인 TC 에 기한' });
  });
});

// WORKER-UNIFY: hands = the census — the run doctor's hand set is the census' hands with a live pane (built like census.sim.test).
describe('handStallCandidates — the run doctor reads the one worker census', () => {
  const census = (sourceErrors: string[] = []) => {
    const discovery = discoverWorkers({
      registry: [
        { address: 'HAND-24', host: 'gcp3', target: 'els:w042/t624/p174', wake: 'els', runtime: 'eln' },
        { address: 'HAND-40', host: 'minih', target: 'els:w060/t640/p400', wake: 'els', runtime: 'eln' },
      ],
      panes: [{ address: 'gcp3:w042/t624/p174', host: 'gcp3', model: 'claude:claude-sonnet-5-5', status: { state: 'IDLE', since: min(50) } }],
      live: new Set(['HAND-01']), isWorker: () => true,
    });
    return buildWorkerCensus({
      hands: [
        { seat: 'HAND-01', home: 'TC', state: 'working', host: 'mshq', address: 'mshq:w1/t1/p1', model: 'x-ai/grok-4.1-fast', heartbeatAt: min(1) },
        { seat: 'HAND-24', home: 'TC', state: 'no-pane' },
        { seat: 'HAND-30', home: 'TC', state: 'no-pane' },
        { seat: 'HAND-40', home: 'TC', state: 'no-pane' },
      ],
      discovery,
      registry: [{ id: 'w-acp-1', kind: 'pane-agent', host: 'mshq', owner: 'DSP', parent: null, actualState: 'idle', updatedAt: new Date(min(5)).toISOString(),
        capabilitiesJson: '{"fleet":{"driver":"child-harness"},"model":"agy:gemini-4-hydrogen-high"}' }],
      policy: loadWorkerProfilePolicy(), census: null, now: NOW, sourceErrors,
    });
  };
  // the listing rows: the local pane names its seat by cwd · the VM pane names no seat and no cwd (bound only by the registry row)
  const rows = [
    { address: 'mshq:w1/t1/p1', host: 'mshq', cwd: '/home/x/seats/HAND-01', status: { state: 'WORKING', since: min(3) } },
    { address: 'gcp3:w042/t624/p174', host: 'gcp3', status: { state: 'IDLE', since: min(50) } },
    { address: 'mshq:w9/t9/p9', host: 'mshq', cwd: '/home/x/seats/OP', status: { state: 'IDLE', since: min(9) } },
  ];

  test('candidates = the local hand ⊕ the registry-bound VM hand · no harness child · no pane-less hand · the unanswered host is unobserved', () => {
    const r = handStallCandidates(census(), rows);
    expect(r.candidates!.map(c => ({ seat: c.seat, address: c.address, host: c.host }))).toEqual([
      { seat: 'HAND-01', address: 'mshq:w1/t1/p1', host: 'mshq' },
      { seat: 'HAND-24', address: 'gcp3:w042/t624/p174', host: 'gcp3' },
    ]);
    expect(r.candidates![1]!.row).toEqual({ address: 'gcp3:w042/t624/p174', host: 'gcp3', status: { state: 'IDLE', since: min(50) } });
    expect(r.unobserved).toEqual([{ seat: 'HAND-40', host: 'minih' }]);
  });

  test('an exited registered pane is not live and does not hide a live pane on another host', () => {
    const ended = { ...rows[0]!, state: 'exited' };
    const live = { address: 'other:w2/t2/p2', host: 'other', seat: 'HAND-01', state: 'running' };
    expect(handStallCandidates(census(), [ended, live]).candidates!.find(c => c.seat === 'HAND-01')?.address).toBe('other:w2/t2/p2');
    expect(handStallCandidates(census(), [ended]).candidates!.find(c => c.seat === 'HAND-01')).toBeUndefined();
  });

  test('a census pane-source fault or an unanswered listing = unknown (null), never zero hands', () => {
    expect(handStallCandidates(census(['liveHandPool: els timeout']), rows)).toEqual({ candidates: null, unobserved: null });
    expect(handStallCandidates(census(), null)).toEqual({ candidates: null, unobserved: null });
    // a registry-store fault does not touch the hands
    expect(handStallCandidates(census(['WorkerRegistryStore: locked']), rows).candidates!.map(c => c.seat)).toEqual(['HAND-01', 'HAND-24']);
  });
});
