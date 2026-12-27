import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import { detectSupplyHoles, syncSupplyHoleIncidentsWithResolveGuard as sync } from '../../../kit/work-pull/stimulus-incident.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

// Reconstruction from the board claim, not the unavailable original mail.
const body = '[사건 supply-hole:SOLAR-ONBOARDING-OPENROUTER · P1] supply hole SOLAR-ONBOARDING-OPENROUTER (area UX · stimulus 12.00 ≥ 3 · unclaimed 2884m ≥ 60m) — 책임자 UX · 감지 WORK-STIMULUS-PULL · 시계 30분(20:43Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-MAIL-424016', title: 'Supply hole requires verified recovery before incident resolution',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'ux')?.spec;
    if (!organ) return { ok: false, diff: 'UX organ missing' };
    const mail = { id: 424016, from: 'WORK-STIMULUS-PULL', kind: 'event', body };
    const other = { ...mail, id: 424017, body: body.replaceAll('SOLAR-ONBOARDING-OPENROUTER', 'SOLAR-ONBOARDING-OPENROUTER-OTHER') };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'UX' && id === mail.id; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-17T20:44:00Z');
    const { policy } = loadIncidentPolicy();
    const stimulus = loadPullPolicy().stimulus;
    if (!policy || !stimulus) return { ok: false, diff: 'incident or stimulus policy missing' };
    const io = { stateRoot: ctx.universeRoot, policy };
    const cell: BoardCell = {
      id: 'SOLAR-ONBOARDING-OPENROUTER', title: 'Solar onboarding', owner: 'UX', priority: 'P1',
      status: 'yellow', doneCriterion: 'verified onboarding', updatedAt: '2026-12-01T00:00:00Z',
    };
    const detect = (current: BoardCell) => detectSupplyHoles([current], {
      nowMs: now.getTime(), policy: stimulus, isCoordinator: seat => seat === 'UX',
    });
    const key = 'supply-hole:' + cell.id;
    const opened = sync(io, detect(cell), now, stimulus, true);
    if (!opened.opened.length || opened.holes[0]?.owner !== 'UX') return { ok: false, diff: 'UX incident missing' };
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    const row = rows.find(r => r.id === 'ux:mail#424016');
    const otherRow = rows.find(r => r.id === `ux:mail#${other.id}`);
    if (seen || replies.includes(mail.id) || goals.length || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' || row.symptom !== `mail #424016 from WORK-STIMULUS-PULL: ${body.slice(0, 160)}` || !row.why?.includes('cause not known')) return { ok: false, diff: 'expected unread mail and an open fleet row without a cell' };
    if (otherRow?.status !== 'open' || otherRow.door !== 'fleet-goal' || otherRow.symptom !== `mail #${other.id} from WORK-STIMULUS-PULL: ${other.body.slice(0, 160)}` || otherRow.why !== 'cause not known') return { ok: false, diff: 'guidance leaked to unrelated incident' };
    const guidance = row.why ?? '';
    if (!['msg:424016', 'SOLAR-ONBOARDING-OPENROUTER', '원장', '0.4.19', 'DSP', '자극', '온보딩', '원인 정상화를 확인한 뒤에만', 'resolve', '미결'].every(s => guidance.includes(s))) return { ok: false, diff: 'missing recovery and safe resolution guidance' };
    // A verified handoff and an incomplete board read must both leave the incident open.
    sync(io, [], now, stimulus, false);
    const incident = () => readIncidents(io).find(row => row.key === key);
    if (!incident() || incident()?.state === 'resolved') return { ok: false, diff: 'premature resolution' };
    const recovered = sync(io, detect({ ...cell, status: 'green' }), now, stimulus, true);
    if (recovered.resolved[0]?.key !== key || incident()?.state !== 'resolved') {
      return { ok: false, diff: 'full board recovery did not resolve the incident' };
    }
    return { ok: true };
  },
}];
