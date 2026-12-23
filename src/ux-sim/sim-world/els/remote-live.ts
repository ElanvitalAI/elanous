// ELS-UPDATE-ALL-GRACEFUL 0.3.33: event-injected registered remote turn and timeout.
// The real SSH/ELS/TUI experiment is separate evidence; this pack calls the product core paths.
import { runSeatControl } from '../../../cli/seat-control-cli.js';
import { updateAllElsTabs, type UpdatePane, type UpdateSeatRow } from '../../../els/update-all.js';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';

const DESIRED = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const CWD = '/sim-world/seats/TC';
const ADDRESS = 'msb1:w1/t1/p1';

interface RemoteTurnDevice {
  readonly pane: UpdatePane;
  readonly events: string[];
  rows(): readonly UpdateSeatRow[];
  tick(): Promise<void>;
  time(): number;
  migrate(seat: string, expected: { id: string; ownerPid: number; sessionId: string; workdir: string }): Promise<{ status: string; reason?: string }>;
}

const turnDevice: SimWorldDeviceDef<RemoteTurnDevice> = {
  id: 'els-remote-live-turn-clock',
  title: 'Remote ELS/TUI turn boundary, owner restart, and exact identity ledger event injector',
  create(ctx) {
    let now = 0;
    let accepted = false;
    let current: readonly UpdateSeatRow[] = [{ id: 'tui:401', seat: 'TC', ownerPid: 401, alive: true,
      kind: 'tui', sessionId: 'session-1', workdir: CWD, build: { sha: OLD, source: 'installed' } }];
    const events: string[] = [];
    const mark = (kind: string) => { events.push(kind); ctx.recorder.event(kind, { now, pane: ADDRESS }); };
    let pane: UpdatePane = { address: ADDRESS, host: 'msb1', reach: 'local', seat: 'TC', state: 'working',
      cwd: CWD, pid: 401, kind: 'pty' };
    return {
      get pane() { return pane; },
      events,
      rows: () => current,
      time: () => now,
      migrate: (seat, expected) => runSeatControl(seat, 'migrate', {
        sender: () => 'RES-INFRA', rows: () => current,
        send: async () => { accepted = true; mark('migrate-waiting'); return { status: 'success', reason: 'waiting' }; },
      }, expected),
      tick: async () => {
        now += 1_000;
        if (!accepted) throw new Error('timer advanced before the product migrate request');
        if (now === 1_000) mark('busy-turn-still-running');
        if (now === 2_000) {
          mark('shell-completed');
          current = [];
          mark('owner-gap');
        }
        if (now === 3_000) {
          current = [{ id: 'tui:402', seat: 'TC', ownerPid: 402, alive: true, kind: 'tui',
            sessionId: 'session-1', workdir: CWD, build: { sha: DESIRED, source: 'installed' } }];
          pane = { ...pane, pid: 402, state: 'idle' };
          mark('same-pane-owner-restarted');
        }
      },
    };
  },
};

const remoteLive: SimWorldScenario = {
  id: 'E-REMOTE-LIVE-TURN',
  title: 'registered remote busy TUI waits for turn end and restarts its exact pane owner',
  devices: [turnDevice.id],
  async run(ctx) {
    const device = ctx.device<RemoteTurnDevice>(turnDevice.id);
    const remotePane: UpdatePane = { ...device.pane, reach: 'up' };
    const childReceipts: Awaited<ReturnType<typeof updateAllElsTabs>>[] = [];
    const child = () => updateAllElsTabs({
      sender: () => 'RES-INFRA', expectedDesired: DESIRED,
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [device.pane] }),
      seats: device.rows, migrate: device.migrate, sleep: device.tick, now: device.time, timeoutMs: 3_000,
      localOnly: true,
    });
    const runParentWave = () => updateAllElsTabs({
      sender: () => 'RES-INFRA', expectedDesired: DESIRED,
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'mshq', reach: 'local' }, { name: 'msb1', reach: 'up' }], panes: [remotePane] }),
      seats: () => [], migrate: async () => { throw new Error('remote target must not use the parent ledger'); },
      remoteUpdate: async (_, panes, desired) => {
        if (panes.length !== 1 || panes[0]?.address !== ADDRESS || desired !== DESIRED) throw new Error('wrong remote selection');
        const receipt = await child();
        childReceipts.push(receipt);
        const childRow = receipt.rows.find(row => row.tab === ADDRESS);
        if (!receipt.ok || receipt.rows.length !== 1 || !childRow || childRow.result === 'failed')
          throw new Error(`child refused: ${receipt.reason ?? childRow?.detail ?? 'unknown'}`);
        return { result: childRow.result === 'waiting' ? 'waiting' : 'updated', detail: `SSH simulated; child product row ${childRow.detail}`,
          panes: [childRow] };
      },
      sleep: async () => {}, now: () => 0,
    });
    // Wave 1 (UPDATE-ALL-REMOTE-NO-TURN-WAIT #47247 + #47270): busy remote tab requests migration and returns waiting immediately.
    const wave1 = await runParentWave();
    // Advance the remote host through busy turn -> shell completion -> owner gap -> restarted owner on DESIRED.
    await device.tick();
    await device.tick();
    await device.tick();
    // Wave 2 verifies the restarted owner on DESIRED.
    const parent = await runParentWave();
    const firstChild = childReceipts[0];
    const secondChild = childReceipts[1];
    ctx.recorder.event('els-remote-live-result', { ok: parent.ok, wave1Ok: wave1.ok, wave1Rows: wave1.rows, rows: parent.rows,
      childRows: secondChild?.rows ?? null, events: device.events });
    const firstChildRow = firstChild?.rows.find(row => row.tab === ADDRESS);
    const secondChildRow = secondChild?.rows.find(row => row.tab === ADDRESS);
    const deferredInWave1 = !wave1.ok && firstChild?.ok === true && firstChild.rows.length === 1 && wave1.rows.length === 2
      && wave1.rows[0]?.tab === 'msb1:*' && wave1.rows[0]?.result === 'waiting'
      && wave1.rows[1]?.tab === ADDRESS && wave1.rows[1]?.result === 'waiting'
      && firstChildRow?.result === 'waiting' && firstChildRow?.cause === 'turn-boundary-deferred';
    const correctRows = parent.rows.length === 2 && parent.rows[0]?.tab === 'msb1:*' && parent.rows[0]?.result === 'updated'
      && parent.rows[1]?.tab === ADDRESS && parent.rows[1]?.result === 'updated'
      && parent.rows[1]?.executedSha === DESIRED && parent.rows[1]?.verifiedSessionId === 'session-1'
      && secondChild?.ok === true && secondChild.rows.length === 1 && secondChildRow?.result === 'updated'
      && secondChildRow.executedSha === DESIRED && secondChildRow.verifiedSessionId === 'session-1';
    const correctOrder = device.events.join(',') === 'migrate-waiting,busy-turn-still-running,shell-completed,owner-gap,same-pane-owner-restarted';
    return parent.ok && deferredInWave1 && correctRows && correctOrder ? { ok: true } : {
      ok: false, reason: 'remote busy turn moved before shell completion or wrong pane',
      diff: `wave1 ${JSON.stringify(wave1.rows)}; rows ${JSON.stringify(parent.rows)}; events ${JSON.stringify(device.events)}`,
    };
  },
};

const timeout: SimWorldScenario = {
  id: 'E-REMOTE-TIMEOUT',
  title: 'a silent registered host reports failed host and pane rows without a local migration',
  async run(ctx) {
    let localMigrations = 0;
    const result = await updateAllElsTabs({
      sender: () => 'RES-INFRA', expectedDesired: DESIRED,
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'mshq', reach: 'local' }, { name: 'msb1', reach: 'up' }],
        panes: [{ address: ADDRESS, host: 'msb1', reach: 'up', seat: 'TC', state: 'working', cwd: CWD, pid: 401 }] }),
      seats: () => [], migrate: async () => { localMigrations++; throw new Error('wrong local migration'); },
      remoteUpdate: async () => { throw new Error('injected SSH timeout'); },
      sleep: async () => {}, now: () => 0,
    });
    ctx.recorder.event('els-remote-timeout-result', { ok: result.ok, rows: result.rows, localMigrations });
    const host = result.rows.find(row => row.tab === 'msb1:*');
    const pane = result.rows.find(row => row.tab === ADDRESS);
    return !result.ok && localMigrations === 0 && result.rows.length === 2
      && host?.result === 'failed' && pane?.result === 'failed' ? { ok: true } : {
        ok: false, reason: 'remote timeout falsely updated a pane', diff: JSON.stringify(result.rows),
      };
  },
};

export const simWorldDevices: readonly SimWorldDeviceDef[] = [turnDevice];
export const simWorldScenarios: readonly SimWorldScenario[] = [remoteLive, timeout];
