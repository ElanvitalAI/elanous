import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTuiSelfReport } from '../../../capture/tui-self-report.js';
import { requestRemotePtyControlCapabilities, resetPtyControlIpcForTesting } from '../../../pty-shell/pty-control-ipc.js';
import { setPtyManifestDbPathForTesting, upsertPtyManifest } from '../../../pty-shell/pty-manifest.js';
import { handIdlePolicy, parkedSeat, parkIdleHand } from '../../../tui/hand-idle.js';
import { createHqMailRest } from '../../../kit/remote-hand/hq-mail-rest.js';
import { cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { planGuardian } from '../../../guardian-agent/body.js';
import { addPullHints } from '../../../steward/space/work-next-cli.js';
import { parsePs } from '../../../kit/reap/index.js';
import { createCdpClient } from '../../../browser-cdp/client.js';

const roots: string[] = [];
function temp() { const root = mkdtempSync(join(tmpdir(), 'hand-idle-')); roots.push(root); return root; }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true }); });

test('one simulated idle minute has no recurring control ticks and the first request wakes its owner', async () => {
  const root = temp(), id = 'tui:' + process.pid;
  setPtyManifestDbPathForTesting(join(root, 'manifest.db'));
  const original = globalThis.setInterval;
  const intervals: number[] = [];
  let stop = () => {};
  try {
    globalThis.setInterval = ((fn: () => void, ms: number) => {
      intervals.push(ms);
      return original(fn, ms);
    }) as typeof setInterval;
    stop = startTuiSelfReport({
      surfaceId: id, createMirror: () => null, register() {}, onExit() {}, markClosed() {},
      registerRow: (id, now) => upsertPtyManifest({ id, now, startedAt: now, kind: 'tui', cmd: 'eln' }),
    });
    globalThis.setInterval = original;
    const ticks = intervals.reduce((n, ms) => n + Math.floor(60_000 / ms), 0);
    // 출처: startTuiSelfReport schedules one manifest heartbeat every 15 seconds.
    expect(ticks).toBe(4);
    expect((await requestRemotePtyControlCapabilities(id)).status).toBe('success');
  } finally {
    globalThis.setInterval = original;
    stop();
    resetPtyControlIpcForTesting();
    setPtyManifestDbPathForTesting(null);
  }
});

test('HQ work, a viewer, input and a late turn veto parking, then the same seat resumes once', async () => {
  const root = temp(), seat = 'HAND-99', { ms } = handIdlePolicy(root);
  const park = parkedSeat(root, seat);
  const rest = createHqMailRest({ instanceRoot: () => root, seatStateRoot: () => root, msgPath: () => root, busRoot: () => root });
  const store = fileLeaseStore(cellWriterLeasePath(root));
  const now = Date.now();
  const row = { seat, version: 'sim', cell: 'work', worktree: root, head: '', startedAt: new Date(now).toISOString(),
    lastReceipt: null, lastReceiptAt: null, endedAt: null };
  store.append(row);
  let quiet = true;
  const attempt = (patch = {}, race = false) => parkIdleHand({ ms, now: () => now, quiet: () => quiet,
    leaseFree: async () => rest(seat, { op: 'park-check' }) === true,
    status: async () => { quiet = !race; return { pid: process.pid, attached: false, state: 'idle', inputEmpty: true, ...patch }; },
    save: () => park.save('saved'),
  });
  expect(await attempt()).toBe(false);
  rmSync(cellWriterLeasePath(root));
  const old = new Date(now - 2 * ms).toISOString();
  store.append({ ...row, startedAt: old, endedAt: old });
  for (const veto of [{ attached: true }, { attached: undefined }, { personKeyAt: now - ms }, { inputEmpty: false }, { pid: 0 }])
    expect(await attempt(veto)).toBe(false);
  expect(await attempt({}, true)).toBe(false);
  expect(park.resume(id => id)).toBeUndefined();
  quiet = true;
  expect(await attempt()).toBe(true);
  expect(park.resume(id => id)).toBe('saved');
  addPullHints(root, [{ cell: 'next', seat }], 'DSP', now);
  expect(await attempt()).toBe(false);
  expect(park.resume(id => id)).toBeUndefined();
});

test('idle process CPU floors host load without double counting or charging working hands', () => {
  const host = 'sim', seat = 'HAND-99';
  const plan = (load1: number, state: 'idle' | 'working') => planGuardian({
    now: new Date(), ready: null, registry: new Map(), hands: [{ host, seat, pid: 22, state, idleMs: 10000 }],
    probes: [{ host, load1, ncpu: 2, reachable: true, paid: false }],
    procs: new Map([[host, parsePs('22 2 22 1-00:00:00 60 bun bin/elanous.mjs --provider sim')]]),
  });
  expect(plan(0.1, 'idle').route.ranked[0]?.ratio).toBe(0.3);
  expect(plan(1, 'idle').route.ranked[0]?.ratio).toBe(0.5);
  expect(plan(1, 'idle').idlePressure).toHaveLength(1);
  expect(plan(1, 'working').idlePressure).toEqual([]);
});

test('owned browser shuts renderers down once before transport disposal', async () => {
  const events: string[] = [];
  const client = await createCdpClient({ binary: 'synthetic' }, {
    spawnBinary: () => ({ pid: 123, kill: () => { events.push('term'); return true; } }) as import('node:child_process').ChildProcess,
    resolveUrl: async () => 'synthetic',
    createTransport: async () => ({ send: async method => { events.push(method); return { targetInfos: [] }; }, close: () => events.push('dispose') }),
  });
  await client.close();
  await client.close();
  expect(events.slice(-3)).toEqual(['Browser.close', 'dispose', 'term']);
});
