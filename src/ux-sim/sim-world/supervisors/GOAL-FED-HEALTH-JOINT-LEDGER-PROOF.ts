// SIM-WORLD supervisors · FED-HEALTH-JOINT-LEDGER (0.4.13 P0 · 대표 12-13 08:2x «OP 와 수호자가 연방 전체 헬스를 책임져야 · 공문·리포트를
// Claude OP 도 알게»). The real entries: the live incident notify (kit/incident/live liveIncidentIo) ⊕ a msg store carrying the shipped
// COS door (graphs/policies/cos-door.yaml · steward fresh) ⊕ GUARDIAN's sweep recover (kit/fed-health-sweep recoverFederationHealth).
//   S1 a synthetic absent:outcome-kpi-breach-unacted bound for OP → ledger observe 1 · OP line 1 (not folded into COS) · intake row kept
//   S2 GUARDIAN's sweep → prescribe 1 (parent = the observe row · owner · due) · a second sweep prescribes nothing more
//   E1 a non-health incident (supply-hole) → folded to COS by the door · no ledger row
//   E2 the same health incident re-detected → still one observe row
//   S3 GUARDIAN → OP request through the one door (postFedHealth) → ledger row ⊕ OP line not folded
//   E3 대표 원문 (HUMAN-CEO · OP DM 봇) → OP 직행 (cos-door pass_senders · #380229 «HUMAN-CEO → COS» 재지정 결함)
// No shadow mode — the same door code the live store runs.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import type { IncidentNotice } from '../../../kit/incident/index.js';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { readFedHealthPolicy, readFedHealthRows, fedHealthLine, fedHealthMailRefs } from '../../../kit/fed-health-ledger/index.js';
import { postFedHealth } from '../../../kit/fed-health-ledger/live.js';
import { recoverFederationHealth, type SweepObservation } from '../../../kit/fed-health-sweep/index.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { defaultMsgStorePath } from '../../../msg/msg-path.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

const T0 = new Date('2026-12-12T22:50:32.000Z');
const KPI_KEY = 'absent:outcome-kpi-breach-unacted@2026-12-12T22:24:00.000Z';
const HOLE_KEY = 'supply-hole:LAND-REPAIR-45096';

const notice = (key: string, step: number): IncidentNotice => ({
  kind: 'mail', to: 'OP', role: 'owner', key,
  body: `[사건 ${key} · P1] 합성 — 책임자 OP`,
  dedupeKey: `incident:${key}:${T0.toISOString()}:${step}`,
  mailKind: 'event', actionRequired: false, threadRef: `incident:${key}`,
});

const emptyObservation = (at: Date): SweepObservation => ({
  at: at.toISOString(), actor: 'GUARDIAN', checkedCount: 0, checks: [], findings: [], anomalyCount: 0, recoverableCount: 0, tailnetHumanNeeded: 0,
  stalledLoopCount: 0, expiredLeaseCount: 0, spotGhostCount: 0, permanentGhostCount: 0, answerableBlockCount: 0, grokExpiringCount: 0,
  staleClampCount: 0, paneDriftCount: 0, externalNonTailnetCount: 0,
});

export async function runFedHealthJointLedgerProof(root: string): Promise<SimWorldScenarioOutcome> {
  const policy = readFedHealthPolicy();
  const door = readCosDoorPolicy();
  if (!policy) return fail('policy', 'fed-health-ledger.yaml unreadable');
  if (!door?.healthExempt) return fail('cos-door', 'cos-door.yaml health_exempt: fed-health-ledger not set');
  const store = new MsgStore(defaultMsgStorePath(root), {
    now: () => T0, addressBook: null, batonDir: null, incidentStateRoot: null,
    cosDoor: { policy: door, stewardAgeMs: () => 60_000 }, // steward fresh → ordinary OP mail IS folded into COS
  });
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { from: 'INCIDENT', key, to, body, ...(meta ? { meta } : {}) }).id,
      { now: () => T0 });
    if (!io?.notify) return fail('incident-io', 'liveIncidentIo returned no notify');

    // S1 — the health incident
    io.notify(notice(KPI_KEY, 0));
    const rows1 = readFedHealthRows(root, policy);
    const observe = rows1.filter(r => r.kind === 'observe');
    if (observe.length !== 1 || observe[0]!.class !== 'kpi-unacted' || observe[0]!.severity !== 'P0') return fail('S1-observe-row', rows1);
    const opBox = store.list('OP', 0, 100, { includeAcked: true });
    const kpiMail = opBox.filter(m => (m.refs ?? []).some(r => r.startsWith(`incident:${KPI_KEY}`)));
    if (kpiMail.length !== 1 || (kpiMail[0]!.refs ?? []).some(r => r.startsWith('door-tier:') || r.startsWith('forwarded-from:'))) return fail('S1-op-line-folded', opBox);
    const cosBox = store.list('COS', 0, 100, { includeAcked: true });
    if (cosBox.some(m => (m.refs ?? []).some(r => r.includes(KPI_KEY)))) return fail('S1-folded-into-cos', cosBox);
    const intake = readFileSync(join(root, 'cos', 'intake.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { incident_key?: string });
    if (!intake.some(r => r.incident_key === KPI_KEY)) return fail('S1-intake-row-missing', intake);

    // E1 — a non-health incident still takes the COS door and writes no ledger row
    io.notify(notice(HOLE_KEY, 0));
    const holeAtCos = store.list('COS', 0, 100, { includeAcked: true }).filter(m => (m.refs ?? []).some(r => r.includes(HOLE_KEY)));
    if (holeAtCos.length !== 1 || !(holeAtCos[0]!.refs ?? []).some(r => r.startsWith('door-tier:'))) return fail('E1-non-health-not-folded', holeAtCos);
    if (readFedHealthRows(root, policy).some(r => r.subject === HOLE_KEY)) return fail('E1-non-health-ledger-row', readFedHealthRows(root, policy));

    // E2 — the same health incident re-detected (next ladder step) → still one observe row
    io.notify(notice(KPI_KEY, 1));
    const observe2 = readFedHealthRows(root, policy).filter(r => r.kind === 'observe');
    if (observe2.length !== 1) return fail('E2-duplicate-observe', observe2);

    // S2 — GUARDIAN's sweep prescribes it (real recover entry · escalate-only = no host mutation) · a second sweep adds nothing
    const sweepAt = new Date(T0.getTime() + 5 * 60_000);
    recoverFederationHealth(root, emptyObservation(sweepAt), 'escalate-only', sweepAt);
    recoverFederationHealth(root, emptyObservation(sweepAt), 'escalate-only', new Date(sweepAt.getTime() + 30 * 60_000));
    const rx = readFedHealthRows(root, policy).filter(r => r.kind === 'prescribe');
    if (rx.length !== 1 || rx[0]!.from !== 'GUARDIAN' || rx[0]!.parent !== observe[0]!.id || !rx[0]!.owner || !rx[0]!.due) return fail('S2-guardian-prescribe', rx);

    // S3 — GUARDIAN → OP 공문 (request) through the one door → ledger row ⊕ an OP line the COS door passes
    const req = postFedHealth(root, { kind: 'request', from: 'GUARDIAN', to: 'OP', subject: KPI_KEY, body: '손 풀 스케일 상한 상향 승인 요청', due: new Date(sweepAt.getTime() + 30 * 60_000), parent: rx[0]!.id },
      sweepAt, policy, { mail: (_root, row) => store.append({ from: row.from, to: row.to!, body: fedHealthLine(row), kind: 'request', intent: 'request', needsAck: true, refs: fedHealthMailRefs(row) }).id });
    if (!req.fresh || req.mailId === null) return fail('S3-request-row', req);
    const reqMail = store.list('OP', 0, 100, { includeAcked: true }).find(m => m.id === req.mailId);
    if (!reqMail || reqMail.to !== 'OP' || (reqMail.refs ?? []).some(r => r.startsWith('door-tier:'))) return fail('S3-request-folded', reqMail ?? store.list('COS', 0, 100, { includeAcked: true }));
    // E3 — 대표 원문 (HUMAN-CEO · OP DM 봇 tg-op-bot 의 `eln msg post --from HUMAN-CEO --to OP`) → OP 직행 · COS 재지정 0 (#380229)
    const crown = store.append({ from: 'HUMAN-CEO', to: 'OP', body: '[TG-OP 👑] 오후 1시 랜딩 숫자 알려주세요', kind: 'coord', intent: 'info', priority: 2,
      refs: ['telegram-message:559'], origin: { kind: 'human', seat: 'HUMAN-CEO' } } as never);
    if (crown.to !== 'OP' || (crown.refs ?? []).some(r => r.startsWith('door-tier:') || r.startsWith('forwarded-from:'))) return fail('E3-crown-rerouted-to-cos', crown);
    return { ok: true };
  } finally {
    try { store.close(); } catch { /* closed */ }
  }
}

async function runProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fed-health-joint-'));
  try { return await runFedHealthJointLedgerProof(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FED-HEALTH-JOINT-LEDGER-PROOF',
  title: 'health incident → joint ledger observe 1 · OP line not folded by COS · GUARDIAN prescribe 1 · non-health still folded',
  run: runProof,
}];
