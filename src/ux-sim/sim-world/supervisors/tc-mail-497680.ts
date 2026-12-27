// TC-MAIL-497680 — TC-MAIL-497680 processes WEAVE-PLAY-GRID-DEVICES-CORE supply-hole mail, enforces 30m TC->OP clock, and resolves after verified normalization.
// Synthetic reconstruction from the board claim; original msg:497680 is absent from the checkout.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { boardCauseCells, intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadIncidentPolicy, readIncidents, tick as incidentTick } from '../../../kit/incident/index.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import { detectSupplyHoles, syncSupplyHoleIncidentsWithResolveGuard } from '../../../kit/work-pull/stimulus-incident.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext } from '../../../steward/space/work-next.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

const body = '[사건 supply-hole:WEAVE-PLAY-GRID-DEVICES-CORE · P1] supply hole WEAVE-PLAY-GRID-DEVICES-CORE (area WEAVE · stimulus 24.09 ≥ 3 · unclaimed 1423m ≥ 60m) — 책임자 TC · 감지 WORK-STIMULUS-PULL · 시계 30분(20:08Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TC-MAIL-497680',
    title: 'TC-MAIL-497680 processes WEAVE-PLAY-GRID-DEVICES-CORE supply-hole mail, enforces 30m TC->OP clock, and resolves after verified normalization',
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
        addItem('0.4.27', {
          id: 'WEAVE-PLAY-GRID-DEVICES-CORE',
          title: 'WEAVE-PLAY-GRID-DEVICES-CORE',
          owner: 'TC',
          priority: 'P1',
          doneCriterion: 'WEAVE supply normalized',
        });

        const io = { stateRoot: mainRoot, policy };
        const openedAt = new Date('2026-12-17T19:38:00Z');
        const initialCell: BoardCell = {
          id: 'WEAVE-PLAY-GRID-DEVICES-CORE',
          title: 'WEAVE-PLAY-GRID-DEVICES-CORE',
          owner: 'TC',
          priority: 'P1',
          status: 'yellow',
          doneCriterion: 'WEAVE supply normalized',
          updatedAt: '2026-12-16T19:55:00Z',
        };
        const holes = detectSupplyHoles([initialCell], {
          nowMs: openedAt.getTime(),
          policy: stimulus,
          isCoordinator: seat => seat === 'TC',
        });
        if (holes.length !== 1 || holes[0]?.key !== 'supply-hole:WEAVE-PLAY-GRID-DEVICES-CORE' || holes[0]?.owner !== 'TC') {
          return { ok: false, diff: `expected TC supply-hole:WEAVE-PLAY-GRID-DEVICES-CORE, got ${JSON.stringify(holes)}` };
        }
        const syncedOpen = syncSupplyHoleIncidentsWithResolveGuard(io, holes, openedAt, stimulus, true);
        const incident = () => readIncidents(io).find(r => r.key === 'supply-hole:WEAVE-PLAY-GRID-DEVICES-CORE');
        if (syncedOpen.opened.length !== 1 || incident()?.owner !== 'TC' || incident()?.meta.holder !== 'TC' || incident()?.meta.deadlineAt !== '2026-12-17T20:08:00.000Z') {
          return { ok: false, diff: `expected 30m TC incident ending at 20:08Z, got ${JSON.stringify(incident())}` };
        }

        const mail: OrganMail = { id: 497680, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T19:38:00Z', body };
        const unknown: OrganMail = { id: 424099, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T19:38:00Z', body: '[사건 unknown-supply:OTHER · P1] investigate' };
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
            addItem('0.4.27', { id, title, owner, priority: 'P1', body: goalBody, doneCriterion: claim, dispatchKind: 'ops' });
            goals.push({ id, owner, source, body: goalBody, claim });
            return id;
          },
        });

        const intakeAt = new Date('2026-12-17T19:39:00Z');
        intakeOrganMail(organ, convenerOf(organ).agent!, mainRoot, intakeAt, port, undefined, undefined, () => new Set());
        intakeOrganMail(organ, convenerOf(organ).agent!, mainRoot, intakeAt, port, undefined, undefined, () => new Set());

        const rows = readRx(prescriptionsPath(mainRoot, organ.id));
        const row = rows.find(r => r.id === 'tc:mail#497680');
        const unknownRow = rows.find(r => r.id === 'tc:mail#424099');
        const goal = goals[0];
        if (!seen || box.has(mail.id) || replies.filter(id => id === mail.id).length !== 1 || goals.length !== 1) {
          return { ok: false, diff: `expected single cause cell filing with seen ack & receipt, got seen=${seen} goals=${goals.length} replies=${JSON.stringify(replies)}` };
        }
        if (goal?.id !== 'TC-CAUSE-WEAVE-PLAY-GRID-DEVICES-CORE-1' || goal.owner !== 'TC' || goal.source !== 497680) {
          return { ok: false, diff: `unexpected filed goal metadata: ${JSON.stringify(goal)}` };
        }
        if (!['WEAVE-PLAY-GRID-DEVICES-CORE', '24.09', '1423m', '20:08Z', 'resolve'].every(s => goal.body.includes(s))) {
          return { ok: false, diff: 'filed cell body: ' + goal.body };
        }
        if (row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified' || row.due !== '2026-12-17T20:08:00.000Z' || row.succession.join(',') !== 'TC,OP') {
          return { ok: false, diff: `unexpected prescription row: ${JSON.stringify(row)}` };
        }
        if (!box.has(unknown.id) || unknownRow?.status !== 'open' || unknownRow.why !== 'cause not known') {
          return { ok: false, diff: `unknown-cause guard regressed: ${JSON.stringify(unknownRow)}` };
        }

        // A repeated observation merges into the same incident and does not restart its clock.
        const repeated = syncSupplyHoleIncidentsWithResolveGuard(io, holes, new Date('2026-12-17T20:07:00Z'), stimulus, true);
        if (repeated.opened.length !== 0 || repeated.merged.length !== 1 || readIncidents(io).filter(i => i.key === 'supply-hole:WEAVE-PLAY-GRID-DEVICES-CORE').length !== 1 || incident()?.meta.deadlineAt !== '2026-12-17T20:08:00.000Z') {
          return { ok: false, diff: `repeated observation changed incident or deadline: ${JSON.stringify(incident())}` };
        }
        const early = incidentTick(io, new Date('2026-12-17T20:07:59.999Z'));
        if (early.climbed.length !== 0 || incident()?.meta.holder !== 'TC') return { ok: false, diff: `escalated before deadline: ${JSON.stringify(early)}` };
        // 30-minute deadline expires at 20:08Z -> escalate from TC to OP.
        const climbed = incidentTick(io, new Date('2026-12-17T20:08:00Z'));
        if (!climbed.climbed.includes('supply-hole:WEAVE-PLAY-GRID-DEVICES-CORE→OP') || incident()?.meta.holder !== 'OP' || !incident()?.history.at(-1)?.why?.includes('20:08Z') || incident()?.state === 'resolved') {
          return { ok: false, diff: `expected 20:08Z escalation to OP, got ${JSON.stringify({ climbed: climbed.climbed, incident: incident() })}` };
        }

        // Incomplete board read (allowResolve=false) must not resolve the incident.
        syncSupplyHoleIncidentsWithResolveGuard(io, [], new Date('2026-12-17T20:09:00Z'), stimulus, false);
        if (incident()?.state === 'resolved') {
          return { ok: false, diff: 'premature resolution on incomplete board read' };
        }

        // Normalize WEAVE-PLAY-GRID-DEVICES-CORE on board 0.4.27, re-read board, verify no hole remains, and resolve.
        const claimed = workNext('TC-1', {
          now: () => new Date('2026-12-17T20:10:00Z').getTime(),
          version: '0.4.27', cells: () => listChecklist('0.4.27').items.filter(i => i.id === 'WEAVE-PLAY-GRID-DEVICES-CORE') as BoardCell[],
          scopeOf: () => 'TC', lastActiveMs: () => new Date('2026-12-17T20:10:00Z').getTime(),
          isCoordinator: s => s === 'TC', policy: () => loadPullPolicy(),
          swap: (id, input) => swapOwnerIf('0.4.27', id, input),
          setWriter: (id, input) => setWriterIf('0.4.27', id, input),
        });
        if (claimed.code !== 0 || claimed.cell.id !== 'WEAVE-PLAY-GRID-DEVICES-CORE') return { ok: false, diff: `claim failed: ${JSON.stringify(claimed)}` };
        const afterCells = listChecklist('0.4.27').items
          .filter(i => i.id === 'WEAVE-PLAY-GRID-DEVICES-CORE')
          .map(i => ({ id: i.id, title: i.title, owner: i.owner, priority: i.priority, status: i.status, writer: i.writer, updatedAt: '2026-12-16T19:55:00Z' })) as BoardCell[];
        const remaining = detectSupplyHoles(afterCells, {
          nowMs: new Date('2026-12-17T20:10:00Z').getTime(),
          policy: stimulus,
          isCoordinator: seat => seat === 'TC',
        });
        const recovered = syncSupplyHoleIncidentsWithResolveGuard(io, remaining, new Date('2026-12-17T20:10:00Z'), stimulus, true);
        if (remaining.length !== 0 || recovered.resolved[0]?.key !== 'supply-hole:WEAVE-PLAY-GRID-DEVICES-CORE' || incident()?.state !== 'resolved') {
          return { ok: false, diff: `verified normalization did not resolve incident: ${JSON.stringify({ remaining, recovered, incident: incident() })}` };
        }
        const again = syncSupplyHoleIncidentsWithResolveGuard(io, remaining, new Date('2026-12-17T20:11:00Z'), stimulus, true);
        if (again.opened.length !== 0 || again.resolved.length !== 0 || incident()?.state !== 'resolved') {
          return { ok: false, diff: `repeated recovery changed the resolved incident: ${JSON.stringify(again)}` };
        }
      } finally {
        resetElanousConfigDir();
      }

      // Refusal path: failed fileGoal leaves the row open and the mail unread.
      const refuseRoot = join(ctx.universeRoot, 'refuse');
      mkdirSync(refuseRoot, { recursive: true });
      const refuseBox = new Map<number, OrganMail>([[497680, { id: 497680, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T19:38:00Z', body }]]);
      const refusePort: OrganMailPort = {
        unread: (_address, max) => [...refuseBox.values()].slice(0, max),
        reply: () => {},
        ack: (_address, id) => { refuseBox.delete(id); },
        fileGoal: () => null,
      };
      intakeOrganMail(organ, convenerOf(organ).agent!, refuseRoot, new Date('2026-12-17T19:39:00Z'), refusePort, undefined, undefined, () => new Set());
      const refuseRow = readRx(prescriptionsPath(refuseRoot, organ.id)).find(r => r.id === 'tc:mail#497680');
      if (!refuseBox.has(497680) || refuseRow?.status !== 'open' || !refuseRow.why?.includes('행동 없음')) {
        return { ok: false, diff: `expected open row & unread mail on fileGoal refusal, got ${JSON.stringify(refuseRow)}` };
      }

      ctx.recorder.event('promise-kept-tc-mail-497680', { cell: 'TC-CAUSE-WEAVE-PLAY-GRID-DEVICES-CORE-1', escalatedTo: 'OP', resolved: true });
      return { ok: true };
    },
  },
];
