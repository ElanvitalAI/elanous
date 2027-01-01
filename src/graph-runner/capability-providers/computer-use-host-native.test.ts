import { approvedFileWindow } from '../../ux-sim/sim-world/desktop/screen-hand-approved-native.js';
import { expect, test } from 'bun:test';
import { dragDropHand } from '../../ux-sim/sim-world/supervisors/RTCU-DRAG-DROP-HAND.js';

test('drag exercise requires the follow-up look and releases on stop', async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const door = {
    async execute(command: { cmd_id: string; line: string }) { events.push(command.line); return { ok: true }; },
    async look() { events.push('look'); return { file: 'file', folder: 'folder' }; },
    async release() { events.push('release'); },
  };
  expect(await dragDropHand(door, { signal: controller.signal, destination: 'folder' }))
    .toEqual({ status: 'done', reason: 'The file is in the folder' });
  expect(events).toEqual(['drag 1 2 30 40', 'look']);
  const missing = { ...door, async look() { return null; } };
  expect((await dragDropHand(missing, { signal: controller.signal, destination: 'folder' })).status).toBe('needs-human');
  expect((await dragDropHand(door, { signal: controller.signal, destination: 'trash' })).status).toBe('needs-human');
  const stopped = { ...door, async execute() { controller.abort(); return { ok: true }; } };
  expect((await dragDropHand(stopped, { signal: controller.signal, destination: 'folder' })).status).toBe('needs-human');
  expect(events).toEqual(['drag 1 2 30 40', 'look', 'drag 1 2 30 40', 'release']);
});
import { fakeBrain } from '../../ux-sim/sim-world/graph/rtcu-capability-adapter.js';
import {
  createNativeComputerUseHost, NativeHostUnavailable, type NativeInputBackend, type NativeInputCommand,
  type ScreenLedgerRow, type DomLayer,
} from './computer-use-host-native.js';

const request = { type: 'session.create', data: { mode: 'dry-run', target_app: 'FixtureApp' } };

function arrange(apply?: NativeInputBackend['apply'], dom?: DomLayer, observeModals?: import('./computer-use-host-native.js').NativeHostOptions['observeModals']) {
  const brain = fakeBrain();
  const rows: ScreenLedgerRow[] = [];
  const received: NativeInputCommand[] = [];
  const backend: NativeInputBackend = { platform: 'synthetic',
    apply: apply ?? (async input => { received.push(input); return { applied: true }; }) };
  const host = createNativeComputerUseHost({ gateway: brain.host.gateway, policy: brain.host.policy,
    dom, observeModals, backend, ledger: { append: row => { rows.push(row); } }, brain: (req, signal) => brain.host.bind(req, signal) });
  return { brain, rows, received, host };
}

test('host checks fresh modal observations before dispatch', async () => {
  const windows = [
    { id: 'base', app: 'FixtureApp', approvedApp: 'FixtureApp', modal: false, z: 0, bounds: [0, 0, 500, 500] as const },
    { id: 'first', app: 'FixtureApp', approvedApp: 'FixtureApp', modal: true, z: 1, bounds: [20, 20, 300, 300] as const },
    { id: 'top', app: 'FixtureApp', approvedApp: 'FixtureApp', modal: true, z: 2, bounds: [100, 100, 100, 100] as const },
  ];
  const { host, received } = arrange(undefined, undefined, async () => windows);
  const signal = new AbortController().signal;
  const session = await host.bind(request, signal);
  try {
    expect(await session.execute({ cmd_id: 'top', line: 'click 120 120' }, signal)).toMatchObject({ ok: true });
    expect(await session.execute({ cmd_id: 'background', line: 'click 30 30' }, signal)).toMatchObject({ ok: false, applied: false, reason: 'Action is outside the top modal.' });
    windows.push({ ...windows[0]!, id: 'unexpected', app: 'other', z: 3 });
    expect(await session.execute({ cmd_id: 'unexpected', line: 'click 120 120' }, signal)).toMatchObject({ ok: false, applied: false, reason: 'Unexpected screen.' });
    expect(received.map(command => command.cmdId)).toEqual(['top']);
  } finally { await session.close(); }
});

test('typing proceeds with only the approved window and stops when another app comes in front', async () => {
  const base = { id: 'base', app: 'FixtureApp', approvedApp: 'FixtureApp', approvedTarget: true, modal: false, z: 1, bounds: [0, 0, 500, 500] as const };
  const windows = [base];
  const { host, received } = arrange(undefined, undefined, async () => windows);
  const signal = new AbortController().signal;
  const session = await host.bind(request, signal);
  try {
    expect(await session.execute({ cmd_id: 'first', line: 'type hello' }, signal)).toMatchObject({ ok: true });
    windows.push({ ...base, id: 'new', app: 'other', approvedTarget: false, z: 2 });
    expect(await session.execute({ cmd_id: 'second', line: 'type again' }, signal)).toMatchObject({ ok: false, applied: false });
    expect(received.map(input => input.cmdId)).toEqual(['first']);
  } finally { await session.close(); }
});

test('an unreadable modal observation is refused without input', async () => {
  const { host, received } = arrange(undefined, undefined, async () => [null] as never);
  const signal = new AbortController().signal;
  const session = await host.bind(request, signal);
  try {
    expect(await session.execute({ cmd_id: 'unreadable', line: 'click 120 120' }, signal))
      .toMatchObject({ ok: false, applied: false, reason: 'Screen observation is incomplete.' });
    expect(received).toEqual([]);
  } finally { await session.close(); }
});

test('a drag applied as stop arrives is recorded but never reported as successful', async () => {
  const controller = new AbortController();
  const { host, rows } = arrange(async () => { controller.abort(); return { applied: true }; });
  const session = await host.bind(request, new AbortController().signal);
  expect(await session.execute({ cmd_id: 'd', line: 'drag 1 2 30 40' }, controller.signal))
    .toMatchObject({ ok: false, status: 'applied', applied: true, retry: false });
  expect(rows.map(row => row.phase)).toEqual(['begin', 'applied']);
  await session.close();
});

test('execute sends one admitted command to the backend with begin and applied ledger rows', async () => {
  const { host, rows, received, brain } = arrange();
  const session = await host.bind(request, new AbortController().signal);
  expect(await session.execute({ cmd_id: 'c1', line: 'click 12 34', target: { x: 12, y: 34 } }, new AbortController().signal))
    .toEqual({ cmd_id: 'c1', ok: true, status: 'applied', applied: true, recorded: true, retry: false });
  expect(received).toEqual([{ cmdId: 'c1', line: 'click 12 34', verb: 'click', mode: 'dry-run', targetApp: 'FixtureApp',
    target: { x: 12, y: 34 } }]);
  expect(rows.map(r => r.phase)).toEqual(['begin', 'applied']);
  // The brain's own execute is never used.
  expect(brain.executed).toEqual([]);
});

test('off-allowlist verbs and malformed lines never reach the backend; confirm is ledger-only', async () => {
  const { host, rows, received } = arrange();
  const session = await host.bind(request, new AbortController().signal);
  const signal = new AbortController().signal;
  expect(await session.execute({ cmd_id: 'x', line: 'frobnicate 1 2' }, signal)).toMatchObject({ ok: false });
  expect(await session.execute({ cmd_id: 'y', line: 'click 1\nclick 2' }, signal)).toMatchObject({ ok: false });
  expect(await session.execute({ cmd_id: 'z', line: 'confirm click submit' }, signal)).toMatchObject({ ok: true, applied: false });
  expect(received).toEqual([]);
  expect(rows.map(r => r.phase)).toEqual(['refused', 'refused', 'acknowledged']);
});

test('bind fails closed without a backend or a ledger, before the brain binds', async () => {
  const brain = fakeBrain();
  const base = { gateway: brain.host.gateway, policy: brain.host.policy, brain: brain.host.bind };
  const signal = new AbortController().signal;
  await expect(createNativeComputerUseHost({ ...base, ledger: { append() {} } }).bind(request, signal))
    .rejects.toBeInstanceOf(NativeHostUnavailable);
  await expect(createNativeComputerUseHost({ ...base, backend: { platform: 'synthetic', apply: async () => ({ applied: true }) } })
    .bind(request, signal)).rejects.toBeInstanceOf(NativeHostUnavailable);
  expect(brain.calls).toEqual([]);
});

test('a Linux probe cannot supply native execution or bind the brain', async () => {
  const brain = fakeBrain();
  const host = createNativeComputerUseHost({
    gateway: brain.host.gateway, policy: brain.host.policy, brain: brain.host.bind,
    ledger: { append() {} }, backend: { platform: 'linux', async apply() { return { applied: true }; } },
  });
  await expect(host.bind(request, new AbortController().signal)).rejects.toThrow('native input backend missing');
  expect(brain.calls).toEqual([]);
});

test('abort during input cancels it: nothing applied, cancelled row, execute rejects', async () => {
  const run = new AbortController();
  const { host, rows } = arrange(async (_input, signal) => {
    run.abort(new Error('stop'));
    return signal.aborted ? { applied: false, started: false } : { applied: true };
  });
  const session = await host.bind(request, run.signal);
  await expect(session.execute({ cmd_id: 'c1', line: 'click 1 2' }, run.signal)).rejects.toThrow('stop');
  expect(rows.map(r => r.phase)).toEqual(['begin', 'cancelled']);
});

test('abort after delivery may have started is recorded as unknown, not cancelled', async () => {
  const run = new AbortController();
  const { host, rows } = arrange(async () => {
    run.abort(new Error('stop'));
    return { applied: false };
  });
  const session = await host.bind(request, run.signal);
  await expect(session.execute({ cmd_id: 'c1', line: 'click 1 2' }, run.signal)).rejects.toThrow('stop');
  expect(rows.map(r => r.phase)).toEqual(['begin', 'unknown']);
});

test('a ledger fault blocks input; a closed session refuses; the key is redacted from ledger lines', async () => {
  const brain = fakeBrain();
  const received: string[] = [];
  const backend: NativeInputBackend = { platform: 'synthetic', apply: async input => { received.push(input.line); return { applied: true }; } };
  const faulty = createNativeComputerUseHost({ gateway: brain.host.gateway, policy: brain.host.policy, backend,
    ledger: { append() { throw new Error('disk'); } }, brain: brain.host.bind });
  const signal = new AbortController().signal;
  const broken = await faulty.bind(request, signal);
  expect(await broken.execute({ cmd_id: 'c', line: 'click 1 2' }, signal)).toMatchObject({ ok: false, status: 'failed', applied: false, retry: false });
  expect(received).toEqual([]);

  const { host, rows } = arrange();
  const session = await host.bind(request, signal);
  await session.execute({ cmd_id: 'k', line: `type ${brain.host.gateway.key}` }, signal);
  expect(rows.every(r => !r.line.includes(brain.host.gateway.key))).toBe(true);
  await session.close();
  expect(await session.execute({ cmd_id: 'late', line: 'click 1 2' }, signal)).toMatchObject({ ok: false, reason: 'session closed' });
});

test('applied then the applied row fails: applied-unrecorded, never retried, the next command is refused', async () => {
  const brain = fakeBrain();
  const received: string[] = [];
  const phases: string[] = [];
  const backend: NativeInputBackend = { platform: 'synthetic', apply: async input => { received.push(input.line); return { applied: true }; } };
  const host = createNativeComputerUseHost({ gateway: brain.host.gateway, policy: brain.host.policy, backend,
    ledger: { append(row) { if (row.phase === 'applied') throw new Error('disk'); phases.push(row.phase); } },
    brain: brain.host.bind });
  const signal = new AbortController().signal;
  const session = await host.bind(request, signal);
  expect(await session.execute({ cmd_id: 'a', line: 'click 1 2' }, signal))
    .toMatchObject({ ok: false, status: 'applied-unrecorded', applied: true, recorded: false, retry: false });
  expect(await session.execute({ cmd_id: 'b', line: 'click 3 4' }, signal))
    .toMatchObject({ ok: false, status: 'failed', applied: false, retry: false });
  expect(received).toEqual(['click 1 2']);
  expect(phases).toEqual(['begin']);
});

test('backend throws after delivery started: applied-unknown, never retried, next command refused; a clean refusal stays retryable', async () => {
  const brain = fakeBrain();
  const received: string[] = [];
  let mode: 'throw' | 'refuse' = 'throw';
  const backend: NativeInputBackend = { platform: 'synthetic', async apply(input) {
    received.push(input.line);
    if (mode === 'refuse') return { applied: false, started: false, reason: 'target busy' };
    throw new Error('partial');
  } };
  const make = () => createNativeComputerUseHost({ gateway: brain.host.gateway, policy: brain.host.policy, backend,
    ledger: { append() {} }, brain: brain.host.bind });
  const signal = new AbortController().signal;
  const session = await make().bind(request, signal);
  expect(await session.execute({ cmd_id: 'a', line: 'type hello' }, signal))
    .toMatchObject({ ok: false, status: 'applied-unknown', applied: 'unknown', retry: false });
  expect(await session.execute({ cmd_id: 'b', line: 'click 1 2' }, signal)).toMatchObject({ status: 'failed', retry: false });
  expect(received).toEqual(['type hello']);
  mode = 'refuse';
  const clean = await make().bind(request, signal);
  expect(await clean.execute({ cmd_id: 'c', line: 'click 1 2' }, signal))
    .toMatchObject({ ok: false, status: 'not-applied', applied: false, retry: true });
});


test('dry-run never resolves or dispatches a real DOM action', async () => {
  const { host, received } = arrange(undefined, { async resolve() { throw new Error('real DOM must not run'); } });
  const session = await host.bind(request, new AbortController().signal);
  try {
    expect(await session.execute({ cmd_id: 'c1', line: 'click 12 34' }, new AbortController().signal))
      .toMatchObject({ ok: true });
    expect(received.map(row => row.line)).toEqual(['click 12 34']);
  } finally { await session.close(); }
});

test('supervised file-window input is applied once and unsupervised or replayed input is refused', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'native-approval-'));
  try { await approvedFileWindow(root); } finally { rmSync(root, { recursive: true, force: true }); }
});
