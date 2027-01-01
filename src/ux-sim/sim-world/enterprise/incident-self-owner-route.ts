// INCIDENT-SELF-OWNER-ROUTE — Self-owned incident routes to ledger and bell without self-mail
import { raise, readIncidents, tick } from '../../../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { defaultMsgStorePath } from '../../../msg/msg-path.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { readSeatBell, seatBellPath } from '../../../msg/seat-bell.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const liveScenarios: readonly SimWorldScenario[] = [
  {
    id: 'INCIDENT-SELF-OWNER-ROUTE',
    title: 'Self-owned incident routes to ledger and bell without self-mail',
    async run(ctx) {
      const dbPath = defaultMsgStorePath(ctx.universeRoot);
      const store = new MsgStore(dbPath);
      try {
        const io = liveIncidentIo(ctx.universeRoot, (key, to, body, meta) =>
          postIncidentMail(store, { from: 'GUARDIAN', key, to, body, ...(meta ? { meta } : {}) }).id,
        );
        if (!io) return simWorldFailure('liveIncidentIo-null', 'liveIncidentIo returned null');

        const baseAt = new Date('2026-12-13T12:00:00.000Z');
        // C1: 10 GUARDIAN-detected self-owned incidents -> ledger rows + bell, 0 GUARDIAN->GUARDIAN mails
        const selfResults = Array.from({ length: 10 }, (_, idx) =>
          raise(io, {
            key: `hq-swap-94-${idx}`,
            owner: 'GUARDIAN',
            coordinator: 'TC',
            by: 'GUARDIAN',
            severity: 'P1',
            detail: `HQ swap usage is 94 percent (${idx})`,
            actionRequired: true,
          }, new Date(baseAt.getTime() + idx * 60_000)),
        );

        const selfOpenedCount = selfResults.filter(r => r.outcome === 'opened').length;
        const selfNoticeKinds = [...new Set(selfResults.flatMap(r => r.notices.map(n => n.kind)))];
        const guardianInbox = store.list('GUARDIAN', 0, 100, { includeAcked: true });
        const guardianBell = readSeatBell(seatBellPath(dbPath, 'GUARDIAN'));
        const ledgerSelfRows = readIncidents(io).filter(i => i.owner === 'GUARDIAN' && i.meta.detectors[0] === 'GUARDIAN');

        if (selfOpenedCount !== 10 || ledgerSelfRows.length !== 10) {
          return simWorldFailure('self-ledger-missing', `expected 10 self-owned ledger rows, got opened=${selfOpenedCount} ledger=${ledgerSelfRows.length}`);
        }
        if (selfNoticeKinds.length !== 1 || selfNoticeKinds[0] !== 'bell') {
          return simWorldFailure('self-notice-not-bell', `expected notice kind=bell, got ${JSON.stringify(selfNoticeKinds)}`);
        }
        if (guardianInbox.length !== 0) {
          return simWorldFailure('guardian-self-mail-written', `expected 0 GUARDIAN->GUARDIAN mails, got ${guardianInbox.length}`);
        }
        if (!guardianBell) {
          return simWorldFailure('guardian-bell-missing', 'expected GUARDIAN.bell to be rung');
        }

        // E1: owner != detector -> owner mail unchanged
        const otherRes = raise(io, {
          key: 'external-owner-route',
          owner: 'DSP',
          coordinator: 'TC',
          by: 'GUARDIAN',
          severity: 'P1',
          detail: 'DSP must inspect external queue',
        }, new Date(baseAt.getTime() + 11 * 60_000));
        const dspInbox = store.list('DSP', 0, 100, { includeAcked: true });
        if (otherRes.notices[0]?.kind !== 'mail' || dspInbox.length !== 1) {
          return simWorldFailure('other-owner-mail-broken', `expected mail to DSP, got kind=${otherRes.notices[0]?.kind} inbox=${dspInbox.length}`);
        }

        // Clock expiry on self-owned incident still climbs to coordinator TC via mail
        const climbed = tick(io, new Date(baseAt.getTime() + 65 * 60_000));
        const tcInbox = store.list('TC', 0, 100, { includeAcked: true });
        if (!climbed.climbed.includes('hq-swap-94-0→TC') || tcInbox.length < 1) {
          return simWorldFailure('self-escalation-broken', `expected TC escalation mail, climbed=${JSON.stringify(climbed.climbed)} tcInbox=${tcInbox.length}`);
        }

        ctx.recorder.event('incident.self-owner-route', {
          selfOpenedCount,
          selfNoticeKinds,
          guardianSelfMailCount: guardianInbox.length,
          guardianBellAt: guardianBell.at,
          dspMailCount: dspInbox.length,
          tcEscalatedCount: tcInbox.length,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 0,
          costUsd: 0,
          timeMs: 1,
        });
        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
// Main's Guardian HQ scene and batch route remain part of the same scenario.
import { join, resolve } from 'node:path';
import { loadIncidentPolicy, raiseAll, type IncidentIo } from '../../../kit/incident/index.js';
import { runElanSimFile } from '../../elan-sim/run.js';

const REPO = resolve(import.meta.dir, '../../../../');
const GUARDIAN_SCENE = join(REPO, 'src/ux-sim/elan-sim/scenes/guardian/GUARDIAN-HQ-SWAP-94-SELF-MAIL-1213.yaml');

const mainScenarios: readonly SimWorldScenario[] = [
  {
    id: 'INCIDENT-SELF-OWNER-ROUTE',
    title: 'Self-detected incidents ring the ledger without sending self-mail',
    async run(ctx) {
      // Keep the existing Guardian wake/swap path in the evidence, using its real scene with isolated fake devices.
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
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...liveScenarios[0]!,
  async run(ctx) {
    const live = await liveScenarios[0]!.run(ctx);
    if (!live.ok) return live;
    return mainScenarios[0]!.run(ctx);
  },
}];
