// SIM-WORLD supervisors · AUD-SUP-REPRESENTATIVE (대표 11-30 10:3x «AUD 좋습니다») — the supervisor auditor speaks as AUD, the SUP space
// representative: one «SUP 한 장» per 4h slot ⊕ ONE OP card · its decision requests are OP's 체계 회의 agenda, never a person's question in
// COS's box (질문 회고 20261130-09: SUPERVISOR-AUDITOR → COS decision requests 11/11 unanswered).
// The REAL path: the shipped graph body (graphs/triggers/supervisor-auditor-agent.yaml · GRAPH_BODY_TICK) on the shared kind
// fleet-audit.observe ⊕ the shipped tables (graphs/policies/sup-report.yaml · cos-door.yaml · kit/mail-door addresses.yaml ⊕ the
// steward-mail router) ⊕ a REAL msg store (the COS door · the OP machine digest at its one write path) ⊕ the real system-senders
// derivation over the repo cards. Fakes: the fleet homes (written exactly as the runtime writes them) · the result-contract rows ·
// the bus · telegram. Literal expectations (OPS-RULES 11) · LLM 0 · no ssh.
//   AUD-SUP-REPORT: SUP 6 — 수호자 KPI 위반 130분 ∧ 행동 0 (감시만) · DOC KPI 위반 30분 (행동 중 · 결과 계약 실패 1) · 열차 관리자 틱 120분
//                   (멈춤) · 판정 집사 · 발행 매니저 정상 · AUD 자신 — ⊕ one AUD incident decision request to OP before the tick →
//                   page 20261130-13 with 3 abnormal lines ⊕ 3 proposals ⊕ 2 agenda rows · ONE card → COS ② (door-tier:important) ·
//                   COS person-question rows from AUD 0 · OP inbox rows from AUD 0 (the agenda lane folds them into OP's 30-min card) ·
//                   AUD ⊕ SUPERVISOR-AUDITOR are declared system senders · the next tick in the same slot writes no second card.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, withSupAgenda, type FleetAuditDeps, type SupDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readSupReportPolicy, supFailedBy, supOverlaps } from '../../../kit/fleet-audit/sup-report.js';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { BUILTIN_MAIL_ADDRESSES_FILE, readMailAddressBook } from '../../../kit/mail-door/addresses.js';
import { deriveSystemSenders } from '../../../kit/mail-route/system-senders.js';
import { readStewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { MsgStore, type Message } from '../../../msg/msg-store.js';
import { seedAgent, type FakeAgent } from './fleet-audit.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-11-30T04:07:00Z'); // 13:07 KST — the 13 slot of sup-report.yaml (window 4h · daily 21 · +540)
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const at = (min: number) => new Date(T0 + min * MIN);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

const SUP: readonly FakeAgent[] = [
  { id: 'guardian', l0: 'OP', tickAgoMin: 4, kpiOk: false, breachAgoMin: 130, journal: [{ status: 'refused', what: 'route: 권한 밖 행동', agoMin: 20 }] },
  { id: 'run-doctor', l0: 'TC', tickAgoMin: 6, kpiOk: false, breachAgoMin: 30, journal: [{ status: 'acted', what: 'retried run', agoMin: 10 }] },
  { id: 'train-manager', l0: 'TC', tickAgoMin: 120, kpiOk: true },
  { id: 'judge-butler', l0: 'JUD', tickAgoMin: 5, kpiOk: true, journal: [{ status: 'acted', what: 'signed', agoMin: 8 }] },
  { id: 'release-rocket', l0: 'OP', tickAgoMin: 9, kpiOk: true, journal: [{ status: 'acted', what: 'rehearsal', agoMin: 40 }] },
];

async function supReport(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, 'state'); const seatState = join(ctx.universeRoot, 'seat-state');
  mkdirSync(stateRoot, { recursive: true });
  for (const a of SUP) seedAgent(stateRoot, a, T0);
  const cosDoor = readCosDoorPolicy(); const sp = readSupReportPolicy();
  if (!cosDoor || !sp) return fail('tables', { cosDoor: !!cosDoor, sup: !!sp });
  let clock = T0 - 20 * MIN;
  const store = new MsgStore(join(mkdtempSync(join(ctx.universeRoot, 'msg-')), 'm.db'), { now: () => new Date(clock), addressBook: readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]), cosDoor: { policy: cosDoor, stewardAgeMs: () => MIN } });
  try {
    const card = readGraphBody('supervisor-auditor-agent').card;
    const posted: Message[] = []; const keys = new Set<string>();
    const send = (key: string, to: string, body: string, kind: string, intent: 'info' | 'decision'): number | null => {
      if (keys.has(key)) return null; keys.add(key);
      const m = store.post({ from: card.address, to, body, kind, intent, refs: [key] }); posted.push(m); return m.id;
    };
    const sup: SupDeps = {
      policy: () => readSupReportPolicy(), seatState: () => seatState,
      outcomes: (p, since, until) => ({ line: '결과 계약: 대기 0 · 충족 4 · 실패 1 · 미측정 0 · 미계약 행동 0',
        failedBy: supFailedBy(p, [{ by: 'RUN-DOCTOR', state: 'failed', deadlineAt: at(-50).toISOString() }, { by: 'GUARDIAN', state: 'met', deadlineAt: at(-40).toISOString() },
          { by: 'JUDGE-BUTLER', state: 'failed', deadlineAt: at(-600).toISOString() }], since, until) }),
      overlaps: (p) => supOverlaps(p, [{ kpi: 'host_load_per_cpu', declaredBy: ['agent:guardian'], owners: ['guardian'] }, { kpi: 'watch_only_agents', declaredBy: ['graph:supervisor-auditor-agent'], owners: ['judge-butler'] }]),
      write: (f, t) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t); return true; },
    };
    const members: FleetMember[] = SUP.map(a => ({ id: a.id, l0: a.l0, trigger: null, cadenceMin: 15 }));
    const deps: FleetAuditDeps = {
      members: () => members, reading: (m, now, w) => readFleetReading(stateRoot, m, now, w), refire: () => ({ ok: false, line: 'no registry' }),
      post: (key, to, body, kind) => send(key, to, body, kind, 'info'), bus: () => 'posted', notify: () => true, sup,
    };
    // before the tick: one result-contract incident to OP from AUD (the live outcomes port: request ⊕ intent decision ⊕ its key ref)
    const incident = withSupAgenda((key, to, body) => send(key, to, body, 'request', 'decision'), sup, () => new Date(clock));
    incident('incident:readback:wake:OP:msg:7:2026-11-30T03:30:00Z:0', 'OP', '[사건 readback:wake:OP:msg:7 · P1] 받음 확인 실패 — wake → OP (msg:7) · 책임자 OP · 감지 HAND-26');
    const body = createFleetAuditBody({ stateRoot, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: (k, to, b, kind = 'request') => send(k, to, b, kind, 'info'), beat: () => {} };
    const tick = async (min: number) => { clock = T0 + min * MIN; return tickAgent(card, body, ports, at(min), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) }); };
    const r1 = await tick(0); const r2 = await tick(15);

    const page = join(seatState, 'OPS', 'sup-report', '20261130-13.md');
    const text = existsSync(page) ? readFileSync(page, 'utf8') : '';
    const cards = posted.filter(m => (m.refs ?? []).some(r => r.startsWith('sup-report:')));
    const c = cards[0];
    const cardLines = c ? c.body.split('\n') : [];
    const fromAud = (box: string) => store.list(box, 0, 500).filter(m => m.from === 'AUD');
    const sys = deriveSystemSenders(readStewardMailPolicy().systemSenders);
    const parked = store.pendingOpDigest().filter(i => i.sender === 'AUD');
    const obs = {
      name: card.name, address: card.address, kpi: [r1.kpi, r2.kpi],
      page: [text.startsWith('# SUP 한 장 20261130-13 — AUD (SUP 대표 · 감독 감사관)'), text.includes('SUP 루프 에이전트 6종 중 이상 3 (KPI 위반 2 · 감시만 1 · 멈춤 1 · 결과 계약 실패 1 · 겹침 0)'),
        ['수호자', 'DOC(런 닥터)', '열차 관리자', '판정 집사', '발행 매니저', 'AUD(자신)'].every(l => text.includes(`| ${l} |`)), text.includes('- 결정 요청(안건) 2')],
      cards: cards.length, cardTo: c ? [c.to, (c.refs ?? []).filter(r => r.startsWith('door-tier:') || r.startsWith('forwarded-from:')).sort(), c.kind] : null,
      cardHead: cardLines[0] ?? '', cardAbnormal: cardLines.filter(l => l.startsWith('· ')),
      proposals: (cardLines.find(l => l.startsWith('제안: ')) ?? '').split(' / ').length,
      cosQuestions: fromAud('COS').filter(m => !(m.refs ?? []).some(r => r.startsWith('sup-report:'))).length,
      opInbox: fromAud('OP').length,
      agenda: parked.map(i => [i.kind, (i.refs ?? []).includes('door-tier:agenda') && (i.refs ?? []).includes('upward:fold')]),
      system: [sys.has('AUD'), sys.has('SUPERVISOR-AUDITOR')],
    };
    ctx.recorder.event('sup:aud-sup-report', obs);
    const want = {
      name: 'AUD (SUP 대표 · 감독 감사관)', address: 'AUD', kpi: [1, 1],
      page: [true, true, true, true],
      cards: 1, cardTo: ['COS', ['door-tier:important', 'forwarded-from:OP'], 'decision'],
      cardHead: '[AUD · sup-report] SUP 한 장 20261130-13 — 6종 중 이상 3 · 결정 요청 2',
      cardAbnormal: ['· 수호자: KPI 위반 2h10m · 감시만(행동 0)', '· DOC(런 닥터): KPI 위반 30분 · 결과 계약 실패 1', '· 열차 관리자: 멈춤 — 틱 2h 전'],
      proposals: 3, cosQuestions: 0, opInbox: 0,
      agenda: [['request', true], ['request', true], ['info', true]],
      system: [true, true],
    };
    if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('aud-sup-report', obs);
    return { ok: true };
  } finally { store.close(); }
}

async function zeroMinuteBreach(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = readSupReportPolicy();
  if (!policy) return fail('SUP report policy unavailable', null);
  const card = readGraphBody('supervisor-auditor-agent').card;
  const agents = policy.members.filter(m => m.id !== card.id);
  const subject = agents[0]!;
  const cases = [
    { minutes: 0, stalled: false, anomalies: 0, breaches: 0, kind: 'info', kpiProposal: false },
    { minutes: 1, stalled: false, anomalies: 1, breaches: 1, kind: 'decision', kpiProposal: true },
    { minutes: 0, stalled: true, anomalies: 1, breaches: 0, kind: 'decision', kpiProposal: false },
  ];

  for (const [i, scenario] of cases.entries()) {
    const stateRoot = join(ctx.universeRoot, String(i), 'state');
    const seatState = join(ctx.universeRoot, String(i), 'seat-state');
    const members: FleetMember[] = agents.map(m => ({ id: m.id, l0: policy.cardTo, trigger: null, cadenceMin: 15 }));
    for (const member of members) {
      const affected = member.id === subject.id;
      seedAgent(stateRoot, { id: member.id, l0: member.l0, kpiOk: !affected,
        tickAgoMin: affected && scenario.stalled ? 120 : 1,
        ...(affected ? { breachAgoMin: scenario.minutes } : {}),
      }, T0);
    }

    const cards: { to: string; kind: string; body: string }[] = [];
    let page = '';
    const deps: FleetAuditDeps = {
      members: () => members, reading: (m, now, w) => readFleetReading(stateRoot, m, now, w),
      refire: () => ({ ok: false, line: 'No synthetic trigger' }),
      post: (key, to, body, kind) => { if (key.startsWith('sup-report:')) cards.push({ to, kind, body }); return 1; },
      bus: () => 'posted', notify: () => true,
      sup: {
        policy: () => policy, seatState: () => seatState,
        outcomes: () => ({ line: 'No failed outcome contracts', failedBy: {} }),
        overlaps: () => [], write: (_path, content) => { page = content; return true; },
      },
    };
    const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => 1, beat: () => {} };
    await tickAgent(card, createFleetAuditBody({ stateRoot, card }, deps), ports, at(0),
      { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });

    const [report] = cards;
    const observed = {
      cards: cards.length, to: report?.to, kind: report?.kind,
      pageCount: page.includes(`이상 ${scenario.anomalies} (KPI 위반 ${scenario.breaches} ·`),
      cardCount: report?.body.split('\n')[0]?.split(' · 결정 요청')[0]?.endsWith(`중 이상 ${scenario.anomalies}`),
      zeroMinuteCardLine: report?.body.includes('KPI 위반 0분'),
      pageKpiProposal: page.includes('OP 결정: KPI 목표·기한 재검토'),
      cardKpiProposal: report?.body.includes('OP 결정: KPI 목표·기한 재검토'),
    };
    ctx.recorder.event('sup:zero-minute-breach', { minutes: scenario.minutes, stalled: scenario.stalled, observed });
    const expected = { cards: 1, to: policy.cardTo, kind: scenario.kind, pageCount: true, cardCount: true, zeroMinuteCardLine: false,
      pageKpiProposal: scenario.kpiProposal, cardKpiProposal: scenario.kpiProposal };
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return fail('SUP KPI breach threshold', { scenario, observed });
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'AUD-SUP-REPORT', title: 'AUD (SUP 대표): SUP 6종 중 KPI 위반 2 · 멈춤 1 → SUP 한 장 3줄 ⊕ 제안 3 · OP 카드 1 (COS ②) · COS 사람 질문 줄 0 · 결정 요청 = OP 안건 · 같은 슬롯 두 번째 카드 0', run: supReport },
  { id: 'AUD-SUP-ZERO-MIN-NOT-ANOMALY', title: 'AUD SUP reports and proposes KPI decisions only for positive breach durations', run: zeroMinuteBreach },
];
