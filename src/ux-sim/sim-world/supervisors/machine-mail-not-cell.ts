// MACHINE-MAIL-NOT-CELL (B5 · 내부 문서 `TC-SUPER-ELAN` §3 · crown 12-17 03:0x) — the shipped TC organ's real intake on a replay
// of the 12-17 TC mailbox shape: five machine event mails (one per machine sender) ⊕ two people/coordinator requests in one tick.
// Expected: machine mail = ack ⊕ seen only (no cell · no Rx row · no receipt reply) counted per lane · the two requests = one fleet
// row each and no cell: a cell is made for a known cause only (MAIL-CELL-BY-CAUSE), so the one request that names a known cause gets the one
// cell and the one receipt. A later tick does no work on the waiting ones. Expected values are independent literals.
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-16T16:40:00.000Z';
const MAILS = [
  { id: 11, from: 'LAND-GRAPH', kind: 'request', at, body: '[land-graph incident] pr-46512-tsc #46512@3f1c2a9b0d11 changed-tsc=1 — finisher pregate 필요' },
  { id: 12, from: 'GRAPH-TRIGGER', kind: 'request', at, body: '[graph-trigger stalled] judge-butler lastStatus retry-wait 3h — 감독자 재등록 필요' },
  { id: 13, from: 'BRD', kind: 'request', at, body: 'ready→claim 경로의 기술적 차단 요인을 확인해 칸으로 고쳐 주세요' },
  { id: 14, from: 'JUDGE-BUTLER', kind: 'request', at, body: 'SECRET-CLOUD-BACKUP: 조직 봉투 저장 증거 부족 — sim L2 ④ 미충족' },
  { id: 15, from: 'RUN-DOCTOR', kind: 'request', at, body: '[run-doctor] HAND-07 stalled 42m · same signature x2 → 칸 판정 필요' },
  { id: 16, from: 'GUARDIAN', kind: 'request', at, body: '[HQ CPU] other: 10706 CPU-s/h > 3600 CPU-s/h' },
  { id: 17, from: 'UX', kind: 'request', at, body: '데스크톱 채팅 위젯 렌더 계약이 TC 쪽 kit 에서 깨집니다 — 코드 칸 요청' },
  // CROWN-BYPASS (#47079 r1 m1): a person behind a machine sender id keeps the ordinary route
  { id: 18, from: 'GUARDIAN', kind: 'request', at, crownDirective: 'crown-1217-0300', body: 'TC 슈퍼 엘란 완성체를 1순위로' },
  { id: 19, from: 'LAND-GRAPH', kind: 'request', at, body: 'forwarded-from: OP — #47070 착지 뒤 TC apex 두뇌 관측 한 줄' },
  // a machine's own «decision» is its event as well (TC-MAIL-CELL-GEN-STOP): only a person mark makes it a request
  { id: 20, from: 'RUN-DOCTOR', kind: 'request', at, intent: 'decision', body: 'HAND-07 재배정 결정 필요' },
  // the live store defaults needsAck true on every request — a plain machine alert with it stays a lane event (#47079 r1c)
  { id: 25, from: 'LAND-GRAPH', kind: 'request', at, needsAck: true, intent: 'request', body: '[land-graph incident] pr-46600-tsc changed-tsc=1' },
  // the three real msg-store relay shapes (#47079 r1b): refs mark only · «[forwarded from X]» body · «[읽는 몸 없는 X → 주인 Y]» body
  { id: 22, from: 'GUARDIAN', kind: 'request', at, refs: ['forwarded-from:OPT'], body: 'OPT 앞 요청이 TC 로 옮겨짐 — 호스트 정비 창 확인' },
  { id: 23, from: 'RUN-DOCTOR', kind: 'request', at, body: '[forwarded from HAND-03] 손 정지 사유 판정 부탁' },
  { id: 24, from: 'JUDGE-BUTLER', kind: 'request', at, delegatedByCrown: true, body: '[읽는 몸 없는 TC-OLD → 주인 TC] 판정 기준 재확인' },
  { id: 21, from: 'GRAPH-TRIGGER', kind: 'request', at, body: '[graph-trigger exception] tc-super-agent window 2026-12-16T16:30:00.000Z (live) failed 2/2 attempts' },
  // the failure inbox escalates a failure that already has its cell · a person's word on the same failure still files
  { id: 26, from: 'RECOVERY', kind: 'request', at, needsAck: true, intent: 'request', refs: ['failure:BA99-681:Escalate'], body: 'Escalate failure BA99-681. Inspect with eln fail show BA99-681 and close with evidence.' },
  { id: 27, from: 'RECOVERY', kind: 'request', at, crownDirective: 'crown-1223-0640', refs: ['failure:BA99-681:Escalate'], body: 'BA99-681 을 오늘 안에 고쳐 주세요' },
  { id: 28, from: 'LANDING-AUDIT', kind: 'request', at, refs: ['incident:landing-audit-door:pregate-head:review-must-open'], body: 'PR #46512 waits for a receipt' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-MAIL-NOT-CELL',
  title: 'TC intake: machine event mail → incident lane (ack ⊕ seen · durable lane line) · people requests and a person behind a machine id → one row each · a known cause → one cell',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };
    const box = new Map(MAILS.map(m => [m.id, m]));
    const goals: string[] = []; const replies: string[] = []; const seen: number[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [...box.values()],
      reply: (to: string) => { replies.push(to); },
      ack: (_address: string, id: number, options?: { seenRequired?: boolean }) => { if (options?.seenRequired) seen.push(id); box.delete(id); },
      fileGoal: (id: string) => { goals.push(id); return id; },
      cosCard: () => true,
    });
    const now = new Date('2026-12-16T16:45:00.000Z');
    const first = intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const second = intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-16T16:55:00.000Z'), port);
    const third = intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-16T17:05:00.000Z'), port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).map(r => r.id);
    const want = { goals: ['TC-CAUSE-LANDING-PREGATE-REVIEW-1'],
      replies: ['LANDING-AUDIT'],
      seen: [11, 12, 14, 15, 16, 20, 21, 25, 26, 28],
      rows: ['tc:mail#13', 'tc:mail#17', 'tc:mail#18', 'tc:mail#19', 'tc:mail#22', 'tc:mail#23', 'tc:mail#24', 'tc:mail#27', 'tc:mail#28'],
      lanes: { 'TRAIN-MANAGER': 2, 'trigger-owner': 2, 'cell-owner': 1, 'RUN-DOCTOR': 3, GUARDIAN: 1 }, laneLog: [11, 12, 14, 15, 16, 20, 21, 25, 26], secondRead: 0 };
    const { existsSync, readFileSync } = await import('node:fs');
    const { dirname, join } = await import('node:path');
    const logPath = join(dirname(prescriptionsPath(ctx.universeRoot, organ.id)), 'machine-lane.jsonl');
    const laneLog = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { mail: number }).mail).sort((a, b) => a - b) : [];
    const got = { goals: goals.sort(), replies: replies.sort(), seen: seen.sort((a, b) => a - b), rows: [...new Set(rows)].sort(), lanes: first.lanes ?? {}, laneLog, secondRead: third.read };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
