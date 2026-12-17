// TC-SUB-COORD-CONSUME (crown 12-17 03:0x «TC 로 서브 조율자까지 생기는 완성체») — synthetic event on the shipped liaison-map (TRAIN-MANAGER ·
// REVIEW-LOOP · JUDGE-BUTLER · GATE-DESK up = TC · RUN-DOCTOR up = OP) and the shipped TC organ's real intake:
//   DIALOGUE  each child organ's escalation (the shared incident post · refs loop:<child>) reaches the TC body and becomes one Rx row ⊕
//             one fleet goal (the parent consumes it) — no machine lane, no silence
//   LANE      the same child's plain event mail (no loop ref) stays its own lane (MACHINE-MAIL-NOT-CELL) · RUN-DOCTOR (side, not child)
//             escalation to TC stays a lane event (its parent is OP)
//   MEETING   six escalations in one tick (a «council» burst) → five in tick 1 (mail_per_tick) · the sixth in tick 2 · loss 0
//   SPOOF     a child's mail carrying ANOTHER loop's ref (loop:review-loop on a JUDGE-BUTLER mail) is not its escalation → lane
// Expected values are literals.
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-17T04:20:00.000Z';
const esc = (id: number, from: string, body: string) => ({ id, from, kind: 'request', intent: 'request', at, refs: [`loop:${from.toLowerCase()}`, `elan-self-check:${from.toLowerCase()}`], body });
const MAILS = [
  // five valid child escalations in one tick (a council burst · the cap is mail_per_tick 5)
  esc(1, 'TRAIN-MANAGER', '[TRAIN-MANAGER 자기 점검] lands_per_hour 9 < 30 · 60분 행동 0 — 거절 꼴 상위 1 수리 처방 필요'),
  esc(2, 'REVIEW-LOOP', '[REVIEW-LOOP 자기 점검] review_waiting 17 · 리뷰어 공급 0 — 리뷰어 교체 처방 필요'),
  esc(3, 'JUDGE-BUTLER', '[JUDGE-BUTLER 자기 점검] greens_per_hour 2 < 10 · 판정 대기 1,031분 — 단계 정체 기술 원인'),
  esc(4, 'GATE-DESK', '[GATE-DESK 자기 점검] pregate GREEN 0/h · spot room 0 — 자원 처방'),
  esc(7, 'TRAIN-MANAGER', '[TRAIN-MANAGER 자기 점검] landable_ratio 0.2 — 핫 파일 직렬 처방'),
  esc(8, 'JUDGE-BUTLER', '[JUDGE-BUTLER 자기 점검] infra_refusals 4 — 판정 인프라 원인'),
  // lanes: a side organ's escalation (RUN-DOCTOR · parent OP) · a child's plain event (no ref) · a child's mail carrying ANOTHER loop's ref
  esc(5, 'RUN-DOCTOR', '[RUN-DOCTOR 자기 점검] HAND-07 stalled 42m'),
  { id: 6, from: 'JUDGE-BUTLER', kind: 'request', at, body: 'SECRET-CLOUD-BACKUP: 조직 봉투 저장 증거 부족 — sim L2 ④ 미충족' },
  { id: 9, from: 'JUDGE-BUTLER', kind: 'request', at, refs: ['loop:review-loop'], body: '[판정 반송] CANVAS-CHAT-AUTHOR: 계약 장면 미등록' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-SUB-COORD-CONSUME',
  title: 'Child organ escalations reach the TC body and become its rows and goals · plain child events and non-child escalations stay lanes',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };
    const box = new Map(MAILS.map(m => [m.id, m]));
    const goals: string[] = []; const replies: string[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [...box.values()],
      reply: (to: string, _from: string, _body: string, replyTo: number) => { replies.push(`${replyTo}:${to}`); },
      ack: (_a: string, id: number) => { box.delete(id); },
      fileGoal: (id: string, _t: string, _o: string, mail: number) => { goals.push(`${mail}:${id}`); return id; },
      cosCard: () => true,
    });
    const t1 = intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-17T04:21:00.000Z'), port);
    const after1 = { goals: [...goals], left: [...box.keys()].sort((a, b) => a - b), lanes: { ...(t1.lanes ?? {}) } };
    const t2 = intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-17T04:31:00.000Z'), port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).filter(r => r.id.includes(':mail#')).map(r => r.id).sort();
    // lanes summed per key across ticks (never overwritten)
    const lanes: Record<string, number> = {};
    for (const t of [t1, t2]) for (const [k, v] of Object.entries(t.lanes ?? {})) lanes[k] = (lanes[k] ?? 0) + v;
    const byId = (a: string[]) => [...a].sort((x, y) => Number(x.split(':')[0]) - Number(y.split(':')[0]));
    const got = { after1: { ...after1, goals: byId(after1.goals) }, goals: byId(goals), replies: byId(replies), rows, lanes, left: box.size, second: t2.rows.slice().sort() };
    const want = {
      // tick 1: the three lane mails are acked · five of the six escalations take the per-tick cap · one waits
      after1: { goals: ['1:TC-MAIL-1', '2:TC-MAIL-2', '3:TC-MAIL-3', '4:TC-MAIL-4', '7:TC-MAIL-7'], left: [8], lanes: { 'RUN-DOCTOR': 1, 'cell-owner': 2 } },
      // each escalation by its mail id: exactly one goal and exactly one receipt per mail (a missing or doubled one fails)
      goals: ['1:TC-MAIL-1', '2:TC-MAIL-2', '3:TC-MAIL-3', '4:TC-MAIL-4', '7:TC-MAIL-7', '8:TC-MAIL-8'],
      replies: ['1:TRAIN-MANAGER', '2:REVIEW-LOOP', '3:JUDGE-BUTLER', '4:GATE-DESK', '7:TRAIN-MANAGER', '8:JUDGE-BUTLER'],
      rows: ['tc:mail#1', 'tc:mail#2', 'tc:mail#3', 'tc:mail#4', 'tc:mail#7', 'tc:mail#8'],
      lanes: { 'RUN-DOCTOR': 1, 'cell-owner': 2 }, left: 0, second: ['tc:mail#8'] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
