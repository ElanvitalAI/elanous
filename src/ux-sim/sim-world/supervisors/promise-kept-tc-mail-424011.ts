// PROMISE-KEPT-TC-MAIL-424011 — TC-MAIL-424011 processes PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE supply-hole mail, enforces 30m TC->OP clock, and resolves after verified normalization.
// The evidence keeps the original message text and transport metadata literal; incident ownership, priority,
// and detector are deliberately not fixture fields and are read back from the incident ledger.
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

const body = '[사건 supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE · P1] supply hole PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE (area UX · stimulus 12.00 ≥ 3 · unclaimed 23431m ≥ 60m) — 책임자 TC · 감지 WORK-STIMULUS-PULL · 시계 30분(20:43Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';

const scenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-TC-MAIL-424011',
    title: 'TC-MAIL-424011 processes PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE supply-hole mail, enforces 30m TC->OP clock, and resolves after verified normalization',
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
        addItem('0.4.19', {
          id: 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE',
          title: 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE',
          owner: 'TC',
          priority: 'P1',
          doneCriterion: 'UX supply normalized',
        });

        const io = { stateRoot: mainRoot, policy };
        const openedAt = new Date('2026-12-17T20:13:00Z');
        const initialCell: BoardCell = {
          id: 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE',
          title: 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE',
          owner: 'TC',
          priority: 'P1',
          status: 'yellow',
          doneCriterion: 'UX supply normalized',
          updatedAt: '2026-12-01T13:42:00Z',
        };
        const holes = detectSupplyHoles([initialCell], {
          nowMs: openedAt.getTime(),
          policy: stimulus,
          isCoordinator: seat => seat === 'TC',
        });
        if (holes.length !== 1 || holes[0]?.key !== 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE' || holes[0]?.owner !== 'TC') {
          return { ok: false, diff: `expected TC supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE, got ${JSON.stringify(holes)}` };
        }
        const incident = () => readIncidents(io).find(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');

        // This is the original synthetic message and its transport metadata. It is the only input event;
        // the incident's P1/TC/WORK-STIMULUS-PULL values must come from the ledger after intake.
        const originalMessage = {
          id: 424011,
          from: 'WORK-STIMULUS-PULL',
          to: 'TC',
          kind: 'event',
          createdAt: '2026-12-17T20:13:00Z',
          body,
        } as const;
        const mail: OrganMail = { id: originalMessage.id, from: originalMessage.from, kind: originalMessage.kind, at: originalMessage.createdAt, body: originalMessage.body };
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
            addItem('0.4.19', { id, title, owner, priority: 'P1', body: goalBody, doneCriterion: claim, dispatchKind: 'ops' });
            goals.push({ id, owner, source, body: goalBody, claim });
            return id;
          },
        });

        const beforeMail = readIncidents(io).filter(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');
        if (beforeMail.length !== 0) {
          return { ok: false, diff: `expected no incident before mailbox intake, observed ${JSON.stringify(beforeMail)}` };
        }
        if (originalMessage.id !== 424011 || originalMessage.to !== 'TC' || originalMessage.from !== 'WORK-STIMULUS-PULL' || originalMessage.kind !== 'event' || originalMessage.createdAt !== '2026-12-17T20:13:00Z' || originalMessage.body !== body) {
          return { ok: false, diff: `expected original msg:424011 metadata and body, observed ${JSON.stringify(originalMessage)}` };
        }
        const intakeAt = new Date('2026-12-17T20:14:00Z');
        const beforeAnyMail = readIncidents(io);
        if (beforeAnyMail.length !== 0) {
          return { ok: false, diff: `expected empty incident ledger before mail intake, observed ${JSON.stringify(beforeAnyMail)}` };
        }
        intakeOrganMail(organ, convenerOf(organ).agent!, mainRoot, intakeAt, port, undefined, undefined, () => new Set());
        const first = readIncidents(io).filter(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');
        if (first.length !== 1) return { ok: false, diff: `expected one incident after first mail, observed ${JSON.stringify(first)}` };
        // Redelivery is a second mailbox event, not merely a second poll of an empty box.
        box.set(mail.id, mail);
        intakeOrganMail(organ, convenerOf(organ).agent!, mainRoot, intakeAt, port, undefined, undefined, () => new Set());

        const opened = readIncidents(io).filter(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');
        const ledgerIncident = opened[0];
        if (opened.length !== 1 || ledgerIncident?.owner !== 'TC' || ledgerIncident.meta.severity !== 'P1' || !ledgerIncident.meta.detectors.includes('WORK-STIMULUS-PULL') || ledgerIncident.meta.holder !== 'TC' || ledgerIncident.meta.deadlineAt !== '2026-12-17T20:43:00.000Z') {
          return { ok: false, diff: `expected ledger to contain exactly one P1 incident owned by TC, detected by WORK-STIMULUS-PULL, held by TC until 20:43Z; observed ${JSON.stringify(opened)}` };
        }
        const rows = readRx(prescriptionsPath(mainRoot, organ.id));
        const row = rows.find(r => r.id === 'tc:mail#424011');
        const unknownRow = rows.find(r => r.id === 'tc:mail#424099');
        const goal = goals[0];
        if (!seen || box.has(mail.id) || replies.filter(id => id === mail.id).length !== 1 || goals.length !== 1) {
          return { ok: false, diff: `expected single cause cell filing with seen ack & receipt, got seen=${seen} goals=${goals.length} replies=${JSON.stringify(replies)}` };
        }
        if (goal?.id !== 'TC-CAUSE-PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE-1' || goal.owner !== 'TC' || goal.source !== 424011) {
          return { ok: false, diff: `unexpected filed goal metadata: ${JSON.stringify(goal)}` };
        }
        if (!['0.4.19', 'DSP', 'PWA-HOSTING-STRATEGY', 'resolve', '미결', 'msg:424011'].every(s => goal.body.includes(s))) {
          return { ok: false, diff: 'filed cell body missing 0.4.19/DSP/PWA-HOSTING-STRATEGY/resolve guidance' };
        }
        if (row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified' || row.due !== '2026-12-17T20:43:00.000Z' || row.succession.join(',') !== 'TC,OP') {
          return { ok: false, diff: `unexpected prescription row: ${JSON.stringify(row)}` };
        }
        if (!box.has(unknown.id) || unknownRow?.status !== 'open' || unknownRow.why !== 'cause not known') {
          return { ok: false, diff: `unknown-cause guard regressed: ${JSON.stringify(unknownRow)}` };
        }

        // No early escalation; an immediate second tick must not climb twice.
        const early = incidentTick(io, new Date('2026-12-17T20:42:59Z'));
        if (early.climbed.length !== 0 || incident()?.meta.holder !== 'TC') {
          return { ok: false, diff: `expected no escalation before 20:43Z and holder TC, observed ${JSON.stringify({ early, incident: incident() })}` };
        }
        // 30-minute deadline expires at 20:43Z -> escalate from TC to OP.
        const climbed = incidentTick(io, new Date('2026-12-17T20:43:00Z'));
        if (!climbed.climbed.includes('supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE→OP') || incident()?.meta.holder !== 'OP' || !incident()?.history.at(-1)?.why?.includes('20:43Z') || incident()?.state === 'resolved') {
          return { ok: false, diff: `expected 20:43Z escalation to OP, got ${JSON.stringify({ climbed: climbed.climbed, incident: incident() })}` };
        }

        const repeatTick = incidentTick(io, new Date('2026-12-17T20:43:01Z'));
        if (climbed.climbed.filter(x => x === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE→OP').length !== 1 || repeatTick.climbed.length !== 0 || incident()?.meta.holder !== 'OP') {
          return { ok: false, diff: `expected exactly one escalation to OP across both ticks, observed ${JSON.stringify({ climbed, repeatTick, incident: incident() })}` };
        }

        // Incomplete board read (allowResolve=false) must not resolve the incident.
        syncSupplyHoleIncidentsWithResolveGuard(io, [], new Date('2026-12-17T20:44:00Z'), stimulus, false);
        if (incident()?.state === 'resolved') {
          return { ok: false, diff: 'premature resolution on incomplete board read' };
        }

        // Normalize PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE on board 0.4.19, re-read board, verify no hole remains, and resolve.
        setItem('0.4.19', 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE', { status: 'green' }, 'JUD-1');
        const afterCells = listChecklist('0.4.19').items
          .filter(i => i.id === 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE')
          .map(i => ({ id: i.id, title: i.title, owner: i.owner, priority: i.priority, status: i.status, writer: i.writer, updatedAt: '2026-12-01T13:42:00Z' })) as BoardCell[];
        const remaining = detectSupplyHoles(afterCells, {
          nowMs: new Date('2026-12-17T20:45:00Z').getTime(),
          policy: stimulus,
          isCoordinator: seat => seat === 'TC',
        });
        const recovered = syncSupplyHoleIncidentsWithResolveGuard(io, remaining, new Date('2026-12-17T20:45:00Z'), stimulus, true);
        if (remaining.length !== 0 || recovered.resolved[0]?.key !== 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE' || incident()?.state !== 'resolved') {
          return { ok: false, diff: `verified normalization did not resolve incident: ${JSON.stringify({ remaining, recovered, incident: incident() })}` };
        }
        box.set(mail.id, mail);
        intakeOrganMail(organ, convenerOf(organ).agent!, mainRoot, new Date('2026-12-17T20:46:00Z'), port, undefined, undefined, () => new Set());
        const afterReplay = readIncidents(io).filter(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');
        if (afterReplay.length !== 1 || afterReplay[0]?.state !== 'resolved') {
          return { ok: false, diff: `expected old mail replay to leave one resolved incident, observed ${JSON.stringify(afterReplay)}` };
        }

      } finally {
        resetElanousConfigDir();
      }

      // Environment edges: the same shipped reader and ledger lifecycle run independently for
      // several hosts, accounts, and OS labels. These are outside-world facts, not incident
      // fixture fields; the product still receives only the mailbox event and fake clock.
      // The mail alone opens the incident, a repeated mail adds none, OP takes over once,
      // and the cleared cause resolves it.
      const edgeMail: OrganMail = { id: 424011, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T20:13:00Z', body };
      const edgeMatrix = [
        { host: 'host-linux-a', account: 'tc-primary', platform: 'linux' },
        { host: 'host-darwin-b', account: 'tc-secondary', platform: 'darwin' },
        { host: 'host-windows-c', account: 'tc-tertiary', platform: 'win32' },
      ] as const;
      for (const edge of edgeMatrix) {
        const edgeRoot = join(ctx.universeRoot, `edge-${edge.host}-${edge.account}-${edge.platform}`);
        mkdirSync(edgeRoot, { recursive: true });
        setElanousConfigDir(edgeRoot);
        try {
          addItem('0.4.19', {
            id: 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE',
            title: 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE',
            owner: 'TC', priority: 'P1', doneCriterion: 'UX supply normalized',
          });
          const edgeIo = { stateRoot: edgeRoot, policy };
          const edgeBox = new Map<number, OrganMail>([[edgeMail.id, edgeMail]]);
          const edgePort: OrganMailPort = ctx.recorder.wrapSeams({
            unread: (_address: string, max: number) => [...edgeBox.values()].slice(0, max),
            reply: () => {},
            ack: (_address: string, id: number) => { edgeBox.delete(id); },
            causeCells: boardCauseCells,
            fileGoal: (id: string, title: string, owner: string, source: number, goalBody: string, claim: string) => {
              addItem('0.4.19', { id, title, owner, priority: 'P1', body: goalBody, doneCriterion: claim, dispatchKind: 'ops' });
              return id;
            },
          });
          intakeOrganMail(organ, convenerOf(organ).agent!, edgeRoot, new Date('2026-12-17T20:14:00Z'), edgePort, undefined, undefined, () => new Set());
          const edgeIncident = () => readIncidents(edgeIo).find(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');
          const openedEdge = readIncidents(edgeIo).filter(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');
          if (openedEdge.length !== 1 || openedEdge[0]?.owner !== 'TC' || openedEdge[0]?.meta.severity !== 'P1' || !openedEdge[0]?.meta.detectors.includes('WORK-STIMULUS-PULL')) {
            return { ok: false, diff: `expected one P1 TC WORK-STIMULUS-PULL incident on ${edge.host}/${edge.account}/${edge.platform}, observed ${JSON.stringify(openedEdge)}` };
          }
          edgeBox.set(edgeMail.id, edgeMail);
          intakeOrganMail(organ, convenerOf(organ).agent!, edgeRoot, new Date('2026-12-17T20:14:00Z'), edgePort, undefined, undefined, () => new Set());
          const repeatedEdge = readIncidents(edgeIo).filter(r => r.key === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE');
          if (repeatedEdge.length !== 1) {
            return { ok: false, diff: `expected duplicate mail to remain one incident on ${edge.host}/${edge.account}/${edge.platform}, observed ${JSON.stringify(repeatedEdge)}` };
          }
          const earlyEdge = incidentTick(edgeIo, new Date('2026-12-17T20:42:59Z'));
          const exactEdge = incidentTick(edgeIo, new Date('2026-12-17T20:43:00Z'));
          const repeatEdge = incidentTick(edgeIo, new Date('2026-12-17T20:43:01Z'));
          if (earlyEdge.climbed.length !== 0 || exactEdge.climbed.filter(x => x === 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE→OP').length !== 1 || repeatEdge.climbed.length !== 0 || edgeIncident()?.meta.holder !== 'OP') {
            return { ok: false, diff: `expected pre-expiry no climb, exact one OP climb, and no repeat on ${edge.host}/${edge.account}/${edge.platform}, observed ${JSON.stringify({ earlyEdge, exactEdge, repeatEdge, incident: edgeIncident() })}` };
          }
          setItem('0.4.19', 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE', { status: 'green' }, 'JUD-1');
          const edgeCells = listChecklist('0.4.19').items.filter(i => i.id === 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE')
            .map(i => ({ id: i.id, title: i.title, owner: i.owner, priority: i.priority, status: i.status, writer: i.writer, updatedAt: '2026-12-01T13:42:00Z' })) as BoardCell[];
          const edgeRemaining = detectSupplyHoles(edgeCells, { nowMs: new Date('2026-12-17T20:45:00Z').getTime(), policy: stimulus, isCoordinator: seat => seat === 'TC' });
          const edgeRecovered = syncSupplyHoleIncidentsWithResolveGuard(edgeIo, edgeRemaining, new Date('2026-12-17T20:45:00Z'), stimulus, true);
          if (edgeRemaining.length !== 0 || edgeRecovered.resolved[0]?.key !== 'supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE' || edgeIncident()?.state !== 'resolved') {
            return { ok: false, diff: `expected cleared cause to resolve on ${edge.host}/${edge.account}/${edge.platform}, observed ${JSON.stringify({ edgeRemaining, edgeRecovered, incident: edgeIncident() })}` };
          }
          ctx.recorder.event('promise-kept-tc-mail-424011.environment-edge', { host: edge.host, account: edge.account, platform: edge.platform, lifecycle: 'opened-on-mail→OP-once→resolved' });
        } finally {
          resetElanousConfigDir();
        }
      }

      // Refusal path: failed fileGoal leaves the row open and the mail unread.
      const refuseRoot = join(ctx.universeRoot, 'refuse');
      mkdirSync(refuseRoot, { recursive: true });
      const refuseBox = new Map<number, OrganMail>([[424011, { id: 424011, from: 'WORK-STIMULUS-PULL', kind: 'event', at: '2026-12-17T20:13:00Z', body }]]);
      const refusePort: OrganMailPort = {
        unread: (_address, max) => [...refuseBox.values()].slice(0, max),
        reply: () => {},
        ack: (_address, id) => { refuseBox.delete(id); },
        fileGoal: () => null,
      };
      intakeOrganMail(organ, convenerOf(organ).agent!, refuseRoot, new Date('2026-12-17T20:14:00Z'), refusePort, undefined, undefined, () => new Set());
      const refuseRow = readRx(prescriptionsPath(refuseRoot, organ.id)).find(r => r.id === 'tc:mail#424011');
      if (!refuseBox.has(424011) || refuseRow?.status !== 'open' || !refuseRow.why?.includes('행동 없음')) {
        return { ok: false, diff: `expected open row & unread mail on fileGoal refusal, got ${JSON.stringify(refuseRow)}` };
      }

      ctx.recorder.event('promise-kept-tc-mail-424011', { cell: 'TC-CAUSE-PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE-1', escalatedTo: 'OP', resolved: true });
      return { ok: true };
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...scenarios,
  { ...scenarios[0]!, id: 'GOAL-LAND-REPAIR-58739-PROOF' },
];
