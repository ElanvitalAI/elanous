// SIM-WORLD supervisors · SUP-AUDIT-KPI-REPLACE (0.4.12 P0 · 주인 OP · RCA seat-state/OP/COORDINATOR-ELAN-RCA-1211.md A3).
//
// The real auditor graph body (graphs/triggers/supervisor-auditor-agent.yaml · createFleetAuditBody) over a fake fleet replaying 12-11:
//   S1 BRD «busy but red» — KPI breach 42h, 25 acts in the window (not watch-only), OP proxied it 3× («대행» mails), its trigger ran
//      1 of 4 windows (stale-skipped), one OP prescription past its deadline. Old verdict (no accountability port = the shipped
//      behaviour before this cell) → «정상» with a high score · new verdict (graphs/policies/sup-audit-kpi.yaml) → «아픔» (KPI 위반
//      지속 · OP 대행 · 틱 굶음 · 처방 기한 지남), counted in the KPI, an owner card climbs the ladder.
//   S2 DSP «acts without effect» — the same requeue on the same 2 targets 10× each, KPI breach 46h → «행동 효과 없음» ⊕ «아픔».
//   S3 a healthy agent stays «정상» in both · lessons no longer lift the score (a 0-lesson healthy agent scores the same as a 5-lesson one).
//   S4 outcome-kpi-breach-unacted «ledger busy» — the shipped outcome-incident node with a refused raise → node fails AND writes one
//      raise-failure row ⊕ one direct owner mail (port) · the auditor's facts line counts it (old: the trigger row only).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { appendJournal } from '../../../loop-agent/journal.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createFleetAuditBody, liveFleetAuditDeps, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { liveRaiseFailed, outcomeIncident, type RaiseFailureRow } from '../../../loops/trigger-nodes.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AUDITOR = 'supervisor-auditor';
/** A sim outcome-check graph (the shipped outcome-kpi-breach-unacted shape: one outcome-incident node · owner OP). */
const SIM_OUTCOME_GRAPH = 'sim-outcome-check';
const T0 = Date.parse('2026-12-11T03:00:00Z');
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit)
const at = (min: number) => new Date(T0 + min * MIN);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });


/** The real input stores the live accountability port reads: OP «대행» mails ⊕ one OP ask to BRD past its deadline (msg store) ⊕ the
 *  trigger fires of the last hour (graph_trigger_fires). Nothing is stubbed between these rows and the verdict. */
function seedStores(stateRoot: string): void {
  const mailAt = (min: number) => new MsgStore(join(stateRoot, 'msg', 'messages.db'), { now: () => at(min), addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
  const post = (min: number, e: Parameters<MsgStore['post']>[0]) => { const st = mailAt(min); try { return st.post(e, { dedupe: false }); } finally { st.close(); } };
  post(-50, { from: 'OP', to: 'BRD', body: '[OP 대행] BRD 트리아지 표 대신 처분 — 옛 PR 12건 park', kind: 'info' });
  post(-40, { from: 'CLAUDE-OP', to: 'TRAIN-MANAGER', body: '[Claude OP 대행] BRD 옛 PR 처분 대신 집행 (#358025)', kind: 'info' });
  post(-30, { from: 'OP', to: 'COS', body: 'BRD 몫 대행 — 07:30 기한 트리아지', kind: 'info' });
  post(-20, { from: 'OP', to: 'DSP', body: '공급 병목 — 02:30 기한', kind: 'info' }); // no marker → not a proxy row
  post(-10, { from: 'DSP', to: 'OP', body: 'BRD 대행 요청', kind: 'info' }); // not a proxy sender
  post(-90, { from: 'OP', to: 'BRD', body: 'BRD 트리아지 — 30분 안에 처분 A–F', kind: 'request', intent: 'request', needsAck: true, deadlineAt: at(-60).toISOString() }); // overdue · no reply
  // the prescription ledger exists and holds nothing open — the auditor MEASURES «소비자 없는 처방 0» instead of reading it as unknown
  mkdirSync(join(stateRoot, 'coord-homeostasis'), { recursive: true });
  writeFileSync(join(stateRoot, 'coord-homeostasis', 'prescriptions.jsonl'), '');
  const db = openTriggerRegistry(stateRoot);
  try {
    const fire = db.query('INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at) VALUES (?, ?, ?, ?, 1, ?)');
    const fires: Record<string, readonly string[]> = { 'brd-agent': ['done', 'stale-skipped', 'stale-skipped', 'stale-skipped'], 'dsp-agent': ['done', 'done', 'memo-skipped', 'done'],
      'ok-agent-agent': ['done', 'done', 'done', 'done'], 'ok-wise-agent': ['done', 'done', 'done', 'done'] };
    for (const [g, st] of Object.entries(fires)) st.forEach((status, k) => fire.run(g, at(-(k * 15 + 5)).toISOString(), 'live', status, at(-(k * 15 + 5)).toISOString()));
  } finally { db.close(); }
}

/** The fleet replaying 12-11 03:00Z: brd (busy, red 42h) · dsp (repeats, red 46h) · ok-agent (healthy, 0 lessons) · ok-wise (healthy, 5 lessons). */
let worlds = 0; // one fresh state root per world (two scenes build a «new» world each)
function world(ctx: SimWorldScenarioContext, withAcct: boolean) {
  const stateRoot = join(ctx.universeRoot, `state-${withAcct ? 'new' : 'old'}-${++worlds}`); mkdirSync(stateRoot, { recursive: true });
  seedAgent(stateRoot, { id: 'brd', l0: 'OP', tickAgoMin: 5, kpiOk: false, breachAgoMin: 42 * 60, lessons: 3,
    journal: Array.from({ length: 25 }, (_, i) => ({ status: 'acted' as const, what: `triage row ${i}`, agoMin: 2 + i })) }, T0);
  seedAgent(stateRoot, { id: 'dsp', l0: 'OP', tickAgoMin: 3, kpiOk: false, breachAgoMin: 46 * 60, lessons: 2 }, T0);
  // DSP's 12-11 journal: requeue-stalled-hand on the same targets every 6 min («unclaim 대상 없음 · no wake»)
  appendJournal(agentHome(stateRoot, 'dsp'), Array.from({ length: 20 }, (_, i) => ({ v: 1 as const, at: at(-(i * 3 + 1)).toISOString(), agent: 'dsp', status: 'acted' as const,
    action: 'requeue-stalled-hand', target: i % 2 ? 'TA-LAND-LAND-GH-ERROR@H1' : 'DESKTOP-MISSION-WORKBENCH@H2', what: 're-queued · mail deduped · no wake', why: 'sim', before: null, after: null,
    evidence: [], undo: null, source: 'tick' as const, by: 'DSP' })));
  const reaped = [20, 30, 40].map(agoMin => ({ status: 'acted' as const, what: 'reaped', agoMin }));
  seedAgent(stateRoot, { id: 'ok-agent', l0: 'TC', tickAgoMin: 4, kpiOk: true, journal: reaped }, T0);
  seedAgent(stateRoot, { id: 'ok-wise', l0: 'TC', tickAgoMin: 4, kpiOk: true, lessons: 5, journal: reaped }, T0);
  if (withAcct) seedStores(stateRoot);
  const members: FleetMember[] = ['brd', 'dsp', 'ok-agent', 'ok-wise'].map(id => ({ id, l0: id.startsWith('ok') ? 'TC' : 'OP', trigger: `${id}-agent`, cadenceMin: 15 }));
  const mails: Array<{ key: string; to: string; body: string }> = []; const keys = new Set<string>();
  const post = (key: string, to: string, body: string) => { if (keys.has(key)) return null; keys.add(key); mails.push({ key, to, body }); return mails.length; };
  const deps: FleetAuditDeps = {
    members: () => members,
    reading: (m, now, windowMin) => readFleetReading(stateRoot, m, now, windowMin),
    refire: () => ({ ok: true, line: 'queued' }),
    post: (k, to, b) => post(k, to, b),
    bus: () => 'posted',
    notify: () => true,
    ...(withAcct ? (() => {
      // the shipped collection doors (msg store · journals · graph_trigger_fires · overdueAsks · raise-failure ledger) on this world's state root
      const live = liveFleetAuditDeps({ stateRoot, card: readGraphBody(`${AUDITOR}-agent`).card } as Parameters<typeof liveFleetAuditDeps>[0]);
      return { acctPolicy: () => readAcctPolicy(), accountability: live.accountability!, raiseFailures: live.raiseFailures! };
    })() : {}),
  };
  const card = readGraphBody(`${AUDITOR}-agent`).card;
  const body = createFleetAuditBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, AUDITOR, card.supervisor), post: (k, to, b) => post(k, to, b), beat: () => {} };
  const tick = async (min: number) => tickAgent(card, body, ports, at(min), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
  const lines = () => readFileSync(join(agentHome(stateRoot, AUDITOR), 'audit', 'latest.md'), 'utf8').split('\n');
  const rows = () => lines().filter(l => /^\| (brd|dsp|ok-|감독 )/u.test(l));
  const observe = (min: number) => withPolicies(card.policies, async () => body.observe({ now: at(min) } as Parameters<typeof body.observe>[0]));
  return { stateRoot, mails, tick, rows, observe };
}

const cell = (row: string | undefined, i: number): string => (row ?? '').split('|').map(s => s.trim())[i] ?? '';
const colOf = (rows: readonly string[], header: string): number => (rows.find(r => r.startsWith('| 감독 ')) ?? '').split('|').map(s => s.trim()).indexOf(header);
const verdictOf = (rows: readonly string[], id: string) => {
  const col = colOf(rows, '판정');
  return col > 0 ? cell(rows.find(r => r.startsWith(`| ${id} `)), col) : '';
};
const scoreOf = (rows: readonly string[], id: string) => Number(cell(rows.find(r => r.startsWith(`| ${id} `)), 6).split(' ')[0]);

async function sceneBusyButRed(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const old = world(ctx, false); const r0 = await old.tick(0); const oldRows = old.rows();
  const neu = world(ctx, true); const r1 = await neu.tick(0); const newRows = neu.rows();
  const obs = {
    old: { brd: verdictOf(oldRows, 'brd'), dsp: verdictOf(oldRows, 'dsp'), ok: verdictOf(oldRows, 'ok-agent'), kpi: r0.kpi, cards: old.mails.filter(m => m.key.startsWith('fleet-audit:owner-card:')).length },
    neu: { brd: verdictOf(newRows, 'brd'), dsp: verdictOf(newRows, 'dsp'), ok: verdictOf(newRows, 'ok-agent'), kpi: r1.kpi,
      cards: neu.mails.filter(m => m.key.startsWith('fleet-audit:owner-card:')).map(m => m.key.split(':')[2]).sort() },
    scores: { oldBrd: scoreOf(oldRows, 'brd'), newBrd: scoreOf(newRows, 'brd'), okAgent: scoreOf(newRows, 'ok-agent'), okWise: scoreOf(newRows, 'ok-wise') },
  };
  ctx.recorder.event('sup-audit-kpi:busy-but-red', obs);
  if (obs.old.brd !== '정상' || obs.old.dsp !== '정상' || obs.old.kpi !== 0) return fail('old-not-blind', obs);
  if (obs.neu.brd !== '아픔 — KPI 위반 지속 · OP 대행 · 틱 굶음 · 처방 기한 지남 · 미회신') return fail('brd-not-sick', obs);
  if (obs.neu.dsp !== '아픔 — KPI 위반 지속 · 행동 효과 없음 · OUTCOME-FAIL; OUTCOME-FAIL: Repeated action without effect') return fail('dsp-not-sick', obs);
  if (obs.neu.ok !== '정상' || obs.neu.kpi !== 2) return fail('kpi-not-outcome', obs);
  if (JSON.stringify(obs.neu.cards) !== JSON.stringify(['brd', 'dsp'])) return fail('no-owner-card', obs);
  if (!(obs.scores.newBrd < obs.scores.oldBrd) || obs.scores.okAgent !== obs.scores.okWise) return fail('score-still-activity', obs);
  return { ok: true };
}

async function sceneRaiseFailureIsFact(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const neu = world(ctx, true);
  const ap = readAcctPolicy().policy;
  if (!ap) return fail('policy-unreadable', 'sup-audit-kpi.yaml');
  // the shipped fallback (liveRaiseFailed: the real ledger row ⊕ the real mail body) with only the mail store boundary faked
  const mailed: Array<{ from: string; key: string; to: string; body: string }> = [];
  const mailPort = (from: string) => (key: string, to: string, body: string) => { mailed.push({ from, key, to, body }); return mailed.length; };
  const out = outcomeIncident({ graphId: SIM_OUTCOME_GRAPH, runId: 'sim-run', input: { stage: 'live', window: at(-5).toISOString(), vars: { stateRoot: neu.stateRoot, seatState: neu.stateRoot } },
    nodeInput: { owner: 'OP', by: 'OUTCOME-CHECK', detail: '[부재 · KPI 위반 중 행동 없음]', receipt: '{stateRoot}/loops/absent-mismatch.jsonl' } }, {
    raise: () => ({ outcome: 'refused', error: 'ledger busy' }),
    raiseFailed: (root, row) => liveRaiseFailed(root, row, mailPort),
    now: () => at(-5),
  });
  const ledgerRows = (() => { try { return readFileSync(join(neu.stateRoot, ap.outcomeRaiseFailure.ledger), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as RaiseFailureRow); } catch { return []; } })();
  const receipt = (() => { try { return readFileSync(join(neu.stateRoot, 'loops', 'absent-mismatch.jsonl'), 'utf8'); } catch { return ''; } })();
  const o = await neu.observe(0); // the auditor's own observation (its facts line) under its shipped policies
  const obs = { outcome: out.outcome, rows: ledgerRows.map(r => `${r.incident}→${r.to}:${r.error}`), mail: mailed.map(m => `${m.from}→${m.to}:${m.body.includes('ledger busy')}`),
    receipt: receipt.length, facts: o.facts.some(f => f.includes('사건 올리기 실패 1')) };
  ctx.recorder.event('sup-audit-kpi:raise-failure', obs);
  if (obs.outcome !== 'fail' || obs.rows.length !== 1 || !obs.rows[0]!.endsWith('→OP:ledger busy')) return fail('raise-failure-silent', obs);
  if (JSON.stringify(obs.mail) !== JSON.stringify(['OUTCOME-CHECK→OP:true'])) return fail('owner-not-mailed', obs);
  if (obs.receipt !== 0) return fail('goal-receipt-on-failure', obs); // the goal ledger stays empty: the registry still retries
  if (!obs.facts) return fail('auditor-blind-to-raise-failure', obs);
  return { ok: true };
}

async function sceneAll(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const scene of [sceneBusyButRed, sceneRaiseFailureIsFact]) { const r = await scene(ctx); if (!r.ok) return r; }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-AUDIT-KPI-REPLACE',
    title: 'SUP-AUDIT-KPI-REPLACE: BRD busy but red 42h ⊕ OP 대행 3 ⊕ tick 25% → old «정상» · new «아픔» ⊕ owner card · DSP same-target repeats → «행동 효과 없음» · lessons no longer score · refused outcome raise → raise-failure row ⊕ auditor fact',
    run: sceneAll,
  },
];
