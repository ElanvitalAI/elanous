// PROMISE-KEPT-TC-MAIL-424015 — TC-MAIL-424015 processes SOLAR-OPTIMIZE supply-hole mail, enforces 30m TC->OP clock, and resolves after verified normalization.
// Synthetic reconstruction from the board claim; original msg:424015 is absent from the checkout.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { boardCauseCells, intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadIncidentPolicy, readIncidents, tick as incidentTick } from '../../../kit/incident/index.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import { detectSupplyHoles, syncSupplyHoleIncidentsWithResolveGuard } from '../../../kit/work-pull/stimulus-incident.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

const body = '[사건 supply-hole:SOLAR-OPTIMIZE · P1] supply hole SOLAR-OPTIMIZE (area SOLAR · stimulus 12.00 ≥ 3 · unclaimed 2942m ≥ 60m) — 책임자 TC · 감지 WORK-STIMULUS-PULL · 시계 30분(20:43Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-TC-MAIL-424015',
    title: 'TC-MAIL-424015 processes SOLAR-OPTIMIZE supply-hole mail, enforces 30m TC->OP clock, and resolves after verified normalization',
    async run(ctx) {
      const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
      if (!organ) return { ok: false, diff: 'TC organ missing' };
      const { policy } = loadIncidentPolicy();
      const stimulus = loadPullPolicy().stimulus;
      if (!policy || !stimulus) return { ok: false, diff: 'incident or stimulus policy missing' };

      const mainRoot = join(ctx.universeRoot, 'main');
      mkdirSync(mainRoot, { recursive: true });
      setElanousConfigDir(mainRoot);
      try {
        addItem('0.4.22', {
          id: 'SOLAR-OPTIMIZE',
          title: 'SOLAR-OPTIMIZE',
          owner: 'TC',
          priority: 'P1',
          doneCriterion: 'SOLAR supply normalized',
        });

        const io = { stateRoot: mainRoot, policy };
        const openedAt = new Date('2026-12-17T20:13:00Z');
        const initialCell: BoardCell = {
          id: 'SOLAR-OPTIMIZE',
          title: 'SOLAR-OPTIMIZE',
          owner: 'TC',
          priority: 'P1',
          status: 'yellow',
          doneCriterion: 'SOLAR supply normalized',
          updatedAt: '2026-12-15T19:41:00Z',
        };
        const holes = detectSupplyHoles([initialCell], {
          nowMs: openedAt.getTime(),
          policy: stimulus,
          isCoordinator: seat => seat === 'TC',
        });
        if (holes.length !== 1 || holes[0]?.key !== 'supply-hole:SOLAR-OPTIMIZE' || holes[0]?.owner !== 'TC') {
          return { ok: false, diff: `expected TC supply-hole:SOLAR-OPTIMIZE, got ${JSON.stringify(holes)}` };
        }
        const syncedOpen = syncSupplyHoleIncidentsWithResolveGuard(io, holes, openedAt, stimulus, true);
        const incident = () => readIncidents(io).find(r => r.key === 'supply-hole:SOLAR-OPTIMIZE');
        if (syncedOpen.opened.length !== 1 || incident()?.owner !== 'TC' || incident()?.meta.holder !== 'TC' || incident()?.meta.deadlineAt !== '2026-12-17T20:43:00.000Z') {
          return { ok: false, diff: `expected 30m TC incident ending at 20:43Z, got ${JSON.stringify(incident())}` };
        }

        const mail: OrganMail = { id: 424015, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T20:13:00Z', body };
        const unknown: OrganMail = { id: 424099, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T20:13:00Z', body: '[사건 unknown-supply:OTHER · P1] investigate' };
        const box = new Map<number, OrganMail>([[mail.id, mail], [unknown.id, unknown]]);
        const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
        const replies: number[] = [];
        let seen = false;

        const port: OrganMailPort = ctx.recorder.wrapSeams({
          unread: (_address: string, max: number) => [...box.values()].slice(0, max),
          reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
          ack: (address: string, id: number, options?: { seenRequired?: boolean }) => {
            if (options?.seenRequired && address === 'TC' && id === mail.id) seen = true;
            box.delete(id);
          },
          causeCells: boardCauseCells,
          fileGoal: (id: string, title: string, owner: string, source: number, goalBody: string, claim: string) => {
            addItem('0.4.22', { id, title, owner, priority: 'P1', body: goalBody, doneCriterion: claim, dispatchKind: 'ops' });
            goals.push({ id, owner, source, body: goalBody, claim });
            return id;
          },
        });

        const intakeAt = new Date('2026-12-17T20:14:00Z');
        intakeOrganMail(organ, convenerOf(organ).agent!, mainRoot, intakeAt, port, undefined, undefined, () => new Set());
        intakeOrganMail(organ, convenerOf(organ).agent!, mainRoot, intakeAt, port, undefined, undefined, () => new Set());

        const rows = readRx(prescriptionsPath(mainRoot, organ.id));
        const row = rows.find(r => r.id === 'tc:mail#424015');
        const unknownRow = rows.find(r => r.id === 'tc:mail#424099');
        const goal = goals[0];
        if (!seen || box.has(mail.id) || replies.filter(id => id === mail.id).length !== 1 || goals.length !== 1) {
          return { ok: false, diff: `expected single cause cell filing with seen ack & receipt, got seen=${seen} goals=${goals.length} replies=${JSON.stringify(replies)}` };
        }
        if (goal?.id !== 'TC-CAUSE-SOLAR-OPTIMIZE-1' || goal.owner !== 'TC' || goal.source !== 424015) {
          return { ok: false, diff: `unexpected filed goal metadata: ${JSON.stringify(goal)}` };
        }
        if (!['0.4.22', 'DSP', 'SOLAR', 'resolve', '미결', 'msg:424015'].every(s => goal.body.includes(s))) {
          return { ok: false, diff: 'filed cell body missing 0.4.22/DSP/SOLAR/resolve guidance' };
        }
        if (row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified' || row.due !== '2026-12-17T20:43:00.000Z' || row.succession.join(',') !== 'TC,OP') {
          return { ok: false, diff: `unexpected prescription row: ${JSON.stringify(row)}` };
        }
        if (!box.has(unknown.id) || unknownRow?.status !== 'open' || unknownRow.why !== 'cause not known') {
          return { ok: false, diff: `unknown-cause guard regressed: ${JSON.stringify(unknownRow)}` };
        }

        // 30-minute deadline expires at 20:43Z -> escalate from TC to OP.
        const climbed = incidentTick(io, new Date('2026-12-17T20:43:00Z'));
        if (!climbed.climbed.includes('supply-hole:SOLAR-OPTIMIZE→OP') || incident()?.meta.holder !== 'OP' || !incident()?.history.at(-1)?.why?.includes('20:43Z') || incident()?.state === 'resolved') {
          return { ok: false, diff: `expected 20:43Z escalation to OP, got ${JSON.stringify({ climbed: climbed.climbed, incident: incident() })}` };
        }

        // Incomplete board read (allowResolve=false) must not resolve the incident.
        syncSupplyHoleIncidentsWithResolveGuard(io, [], new Date('2026-12-17T20:44:00Z'), stimulus, false);
        if (incident()?.state === 'resolved') {
          return { ok: false, diff: 'premature resolution on incomplete board read' };
        }

        // Normalize SOLAR-OPTIMIZE on board 0.4.22, re-read board, verify no hole remains, and resolve.
        setItem('0.4.22', 'SOLAR-OPTIMIZE', { status: 'green' }, 'JUD-1');
        const afterCells = listChecklist('0.4.22').items
          .filter(i => i.id === 'SOLAR-OPTIMIZE')
          .map(i => ({ id: i.id, title: i.title, owner: i.owner, priority: i.priority, status: i.status, writer: i.writer, updatedAt: '2026-12-15T19:41:00Z' })) as BoardCell[];
        const remaining = detectSupplyHoles(afterCells, {
          nowMs: new Date('2026-12-17T20:45:00Z').getTime(),
          policy: stimulus,
          isCoordinator: seat => seat === 'TC',
        });
        const recovered = syncSupplyHoleIncidentsWithResolveGuard(io, remaining, new Date('2026-12-17T20:45:00Z'), stimulus, true);
        if (remaining.length !== 0 || recovered.resolved[0]?.key !== 'supply-hole:SOLAR-OPTIMIZE' || incident()?.state !== 'resolved') {
          return { ok: false, diff: `verified normalization did not resolve incident: ${JSON.stringify({ remaining, recovered, incident: incident() })}` };
        }
      } finally {
        resetElanousConfigDir();
      }

      // Refusal path: failed fileGoal leaves the row open and the mail unread.
      const refuseRoot = join(ctx.universeRoot, 'refuse');
      mkdirSync(refuseRoot, { recursive: true });
      const refuseBox = new Map<number, OrganMail>([[424015, { id: 424015, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T20:13:00Z', body }]]);
      const refusePort: OrganMailPort = {
        unread: (_address, max) => [...refuseBox.values()].slice(0, max),
        reply: () => {},
        ack: (_address, id) => { refuseBox.delete(id); },
        fileGoal: () => null,
      };
      intakeOrganMail(organ, convenerOf(organ).agent!, refuseRoot, new Date('2026-12-17T20:14:00Z'), refusePort, undefined, undefined, () => new Set());
      const refuseRow = readRx(prescriptionsPath(refuseRoot, organ.id)).find(r => r.id === 'tc:mail#424015');
      if (!refuseBox.has(424015) || refuseRow?.status !== 'open' || !refuseRow.why?.includes('행동 없음')) {
        return { ok: false, diff: `expected open row & unread mail on fileGoal refusal, got ${JSON.stringify(refuseRow)}` };
      }

      ctx.recorder.event('promise-kept-tc-mail-424015', { cell: 'TC-CAUSE-SOLAR-OPTIMIZE-1', escalatedTo: 'OP', resolved: true });
      return { ok: true };
    },
  },
];
