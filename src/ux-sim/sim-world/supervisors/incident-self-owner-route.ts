// INCIDENT-SELF-OWNER-ROUTE — real incident routing plus the existing Guardian HQ scene.
import { join, resolve } from 'node:path';
import { loadIncidentPolicy, raise, raiseAll, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../../');
const GUARDIAN_SCENE = join(REPO, 'src/ux-sim/elan-sim/scenes/guardian/GUARDIAN-HQ-SWAP-94-SELF-MAIL-1213.yaml');

const incidentSelfOwnerRoute: SimWorldScenario = {
    id: 'SUPERVISOR-INCIDENT-SELF-OWNER-ROUTE',
    title: 'Self-detected incidents ring the ledger without sending self-mail',
    async run(ctx) {
      const guardian = await runElanSimFile(GUARDIAN_SCENE, 'guardian', { universeRoot: ctx.universeRoot });
      if (guardian.receipt?.verdict !== 'pass') {
        return simWorldFailure('guardian-self-mail-scene-not-green', guardian.receipt?.reason ?? guardian.errors.join(', '));
      }

      const root = join(ctx.universeRoot, 'incident-self-owner-route');
      const policy = loadIncidentPolicy().policy;
      if (!policy) return simWorldFailure('incident-policy-unavailable', 'loadIncidentPolicy returned no policy');
      const mails: string[] = [];
      const bells: string[] = [];
      const io: IncidentIo = {
        stateRoot: root,
        policy,
        notify: notice => { if (notice.kind === 'mail') mails.push(notice.to); },
        fanout: event => { bells.push(event.key); },
      };
      const at = new Date('2026-12-13T12:00:00.000Z');
      const detections = Array.from({ length: 17 }, (_, i) => ({
        key: `guardian-self-${i}`,
        owner: 'GUARDIAN',
        by: 'GUARDIAN',
        severity: 'P0',
        detail: `guardian self incident ${i}`,
      }));
      const opened = raiseAll(io, detections, at);
      const selfRows = readIncidents(io);
      const selfMailPerHour = mails.filter(to => to === 'GUARDIAN').length;
      const selfBells = bells.length;
      if (opened.length !== 17 || selfRows.length !== 17 ||
        !selfRows.every(row => row.owner === 'GUARDIAN' && row.meta.detectors.includes('GUARDIAN')) ||
        selfMailPerHour !== 0 || selfBells !== 17 || new Set(bells).size !== 17) {
        return simWorldFailure('guardian-self-route-mismatch', JSON.stringify({
          opened: opened.length, ledgerRows: selfRows.length, selfMailPerHour, selfBells, uniqueBells: new Set(bells).size,
        }));
      }

      const distinctOwner = raise(io, {
        key: 'guardian-alerts-tc', owner: 'TC', by: 'GUARDIAN', severity: 'P0', detail: 'distinct owner',
      }, new Date('2026-12-13T12:01:00.000Z'));
      if (distinctOwner.notices.map(notice => notice.to).join(',') !== 'TC' ||
        mails.join(',') !== 'TC' || readIncidents(io).length !== 18 || bells.length !== 18) {
        return simWorldFailure('distinct-owner-route-mismatch', JSON.stringify({
          notices: distinctOwner.notices.map(notice => notice.to), mails, ledgerRows: readIncidents(io).length, bells: bells.length,
        }));
      }

      ctx.recorder.event('simkit.metric', { tasks: 18, completed: 18, hints: 0, calls: 0, costUsd: 0 });
      ctx.recorder.event('incident.self_owner_route', {
        guardianScene: guardian.receipt.verdict, selfDetectionsPerHour: 17, selfMailPerHour, selfLedgerRows: 17, selfBells,
        distinctOwnerMail: 'TC',
      });
      return { ok: true };
    },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  incidentSelfOwnerRoute,
  { ...incidentSelfOwnerRoute, id: 'INCIDENT-SELF-OWNER-ROUTE-SUPERVISORS' },
];
