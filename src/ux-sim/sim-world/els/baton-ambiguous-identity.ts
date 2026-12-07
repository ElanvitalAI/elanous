import { resolveBatonIdentity } from '../../../els/baton-identity.js';
import { AUTO_ACTING_SEAT, BatonLease } from '../../../els/baton.js';
import { claudeOpMasterSeat } from '../../../els/claude-op-master.js';
import { updateAllElsTabs, type UpdateAllDeps, type UpdateSeatRow } from '../../../els/update-all.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-BATON-AMBIGUOUS-IDENTITY',
  title: 'Update-all restarts OP on the desired build after reconciling the restored pane identity',
  async run({ recorder }) {
    const desired = 'd'.repeat(40);
    const old = 'a'.repeat(40);
    const host = 'sim';
    const cwd = '/sim/seats/OP';
    let now = Date.parse('2026-12-06T12:00:00Z');
    let op: UpdateSeatRow = {
      id: 'op-session', seat: 'OP', ownerPid: 100, alive: true, kind: 'tui',
      workdir: cwd, sessionId: 'sim-session', build: { sha: old, source: 'installed' },
    };
    const acting: UpdateSeatRow = {
      id: 'acting-session', seat: AUTO_ACTING_SEAT, ownerPid: 200, alive: true, kind: 'tui',
      sessionId: 'sim-acting-session', build: { sha: desired, source: 'installed' },
    };
    const events: string[] = [];
    const event = (action: string) => { events.push(action); recorder.event('els.baton-update', { action }); };
    const lease = new BatonLease(entry => event(entry.action), () => now);
    const master = claudeOpMasterSeat({
      verified: { grantId: 'sim-verified-grant', live: () => true },
      underPane: true,
      ancestorPaneSeat: 'OP',
    });
    const deps: UpdateAllDeps = {
      sender: () => 'OP',
      target: () => ({ desired, installed: desired }),
      list: async () => ({
        panes: [{ address: 'sim:op', host, reach: 'local', seat: 'OP', state: 'idle', cwd, pid: 100, kind: 'eln' }],
        hosts: [{ name: host, reach: 'local' }],
      }),
      seats: () => [op, acting],
      migrate: async () => {
        if (lease.active()?.acting !== AUTO_ACTING_SEAT) return { status: 'failed', reason: 'OP restart without acting lease' };
        event('op-restart');
        op = { ...op, ownerPid: 101, build: { sha: desired, source: 'installed' } };
        return { status: 'success', reason: 'waiting' };
      },
      sleep: async ms => { now += ms; },
      now: () => now,
      baton: {
        acting: AUTO_ACTING_SEAT,
        hand: async (reason, _exclude, seat) => {
          const identity = resolveBatonIdentity({
            automatic: true,
            credential: { seat: 'unknown', pane: 'restored-pane' },
            peer: master,
            master,
          });
          if (identity.kind !== 'resolved' || identity.seat !== 'OP') return { ok: false, reason: 'els baton: ambiguous identity' };
          lease.autoHand(reason, seat);
          return { ok: true };
        },
        giveBack: async memo => { lease.autoReturn(memo); return lease.active() === null; },
        skip: async () => { event('op-skipped'); },
      },
    };
    const result = await updateAllElsTabs(deps);
    const row = result.rows.find(item => item.seat === 'OP');
    if (!result.ok || row?.result !== 'updated' || op.build?.sha !== desired || op.ownerPid !== 101
      || lease.active() !== null || events.join(',') !== 'auto-hand,op-restart,auto-return') {
      return { ok: false, diff: JSON.stringify({ row, build: op.build?.sha, events }), reason: 'op-restart-unverified' };
    }
    return { ok: true };
  },
}];
