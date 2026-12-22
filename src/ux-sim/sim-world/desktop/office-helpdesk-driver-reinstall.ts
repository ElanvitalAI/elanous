import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { browserWindowRig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import { browserFeature } from '../../../../apps/desktop/src/features/browser/index.js';
import type { ElectronMainRuntime } from '../../../../apps/desktop/src/shell/shell.contract.js';
import type { PrinterRepairPort, PrinterReceipt, PrinterState } from '../../../office/printer-driver-reinstall.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Fault = 'none' | 'missing' | 'share-offline' | 'spooler' | 'rollback' | 'secure' | 'stopped';
function printer(fault: Fault) {
  let state: PrinterState = { packagePresent: !['missing', 'share-offline'].includes(fault), driverReady: false, spoolerRunning: true };
  let old: PrinterState;
  const calls: string[] = [];
  const port: PrinterRepairPort = {
    async inspect() { calls.push('inspect'); return { ...state }; },
    async verdict(_handle, action) {
      calls.push(`verdict:${action}`);
      return fault === 'secure' ? 'needs-human' : fault === 'stopped' && action !== 'reinstall' ? 'stopped' : 'allow';
    },
    async fetchOrgPackage() { calls.push('fetch'); state.packagePresent = fault !== 'share-offline'; return state.packagePresent; },
    async snapshot() { calls.push('snapshot'); old = { ...state }; return 'snapshot:synthetic'; },
    async pnputil(_handle, operation) {
      calls.push(`pnputil:${operation}`);
      if (operation === 'restore') {
        if (fault === 'rollback') throw new Error('synthetic-private-host-output');
        state = { ...old }; return true;
      }
      state.driverReady = true; state.spoolerRunning = false; return true;
    },
    async restartSpooler() { calls.push('restart'); state.spoolerRunning = !['spooler', 'rollback'].includes(fault); return state.spoolerRunning; },
    async verifyRollback() { calls.push('verify-rollback'); return JSON.stringify(state) === JSON.stringify(old); },
  };
  return { port, calls, state: () => state };
}

/** Real desktop feature -> authenticated HTTP recipe -> bridgeStep -> recipe step; only the OS port is fake. */
async function desktop(ctx: SimWorldScenarioContext, fault: Fault, available = true) {
  const root = join(ctx.universeRoot, fault + (available ? '' : '-unbound'));
  mkdirSync(root, { recursive: true });
  const device = printer(fault);
  const { electron, win } = browserWindowRig({ dialogResponse: 0 });
  const runtime = createShellContext({
    printerRepair: () => available ? device.port : undefined,
    electron: { ...electron, app: { getPath: () => root, getVersion: () => '0.0.0' },
      Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} }, ipcMain: { handle() {} } } as unknown as ElectronMainRuntime,
    platform: 'win32', paths: { distDir: root, appIconPath: '' },
  });
  Object.assign(runtime.ctx.state, { window: win, hostWindow: win, appView: win.contentView });
  browserFeature.register(runtime.ctx);
  const startup = runtime.registry.windowCreated.find(entry => entry.area === 'Browser panel');
  assert.ok(startup);
  await startup.hook();
  const pane = runtime.ctx.state.browserPane!;
  try {
    const { discovery } = (pane as unknown as { bridge: { discovery: { port: number; token: string } } }).bridge;
    const response = await fetch(`http://127.0.0.1:${discovery.port}/v1/browser/recipe`, {
      method: 'POST', headers: { authorization: `Bearer ${discovery.token}` },
      body: JSON.stringify({ step: 'printer-driver-reinstall', packageHandle: 'printer:synthetic' }),
    });
    assert.equal(response.status, 200);
    const receipt = await response.json() as PrinterReceipt;
    assert.ok(!JSON.stringify(receipt).includes('synthetic-private-host-output'));
    return { receipt, ...device };
  } finally { pane.stopBridge(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-OFFICE-HELPDESK-DRIVER-REINSTALL-PROOF', title: 'Desktop recipe reinstalls printer and verifies pre/post state',
    async run(ctx) {
      const r = await desktop(ctx, 'none');
      assert.equal(r.receipt.outcome, 'done');
      assert.deepEqual(r.receipt.checks, [
        { phase: 'pre', state: { packagePresent: true, driverReady: false, spoolerRunning: true } },
        { phase: 'post', state: { packagePresent: true, driverReady: true, spoolerRunning: true } },
      ]);
      assert.deepEqual(r.calls, ['inspect', 'snapshot', 'verdict:reinstall', 'pnputil:reinstall', 'verdict:restart-spooler', 'restart', 'inspect']);
      ctx.recorder.event('printer.reinstall', { outcome: r.receipt.outcome, checks: r.receipt.checks });
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-HELPDESK-DRIVER-PACKAGE-MISSING', title: 'L2: missing package fetches from org share or yields a card without changing drivers',
    async run(ctx) {
      const fetched = await desktop(ctx, 'missing');
      assert.equal(fetched.receipt.outcome, 'done');
      assert.ok(fetched.calls.indexOf('fetch') < fetched.calls.indexOf('pnputil:reinstall'));
      const missing = await desktop(ctx, 'share-offline');
      assert.equal(missing.receipt.card?.reason, 'package-missing');
      assert.equal(missing.receipt.outcome, 'needs-human');
      assert.ok(!missing.calls.includes('pnputil:reinstall'));
      ctx.recorder.event('printer.package-missing', { recovered: fetched.receipt.outcome, card: missing.receipt.card });
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-HELPDESK-DRIVER-SPOOLER-FAILURE', title: 'L2: failed restart rolls back and returns a card; failed rollback stays explicit',
    async run(ctx) {
      for (const fault of ['spooler', 'rollback'] as const) {
        const r = await desktop(ctx, fault);
        assert.equal(r.receipt.outcome, 'needs-human');
        assert.equal(r.receipt.card?.reason, 'spooler-restart-failed');
        assert.equal(r.receipt.rollback, fault === 'spooler' ? 'verified' : 'failed');
        assert.ok(r.calls.includes('pnputil:restore'));
        if (fault === 'spooler') assert.deepEqual(r.state(), { packagePresent: true, driverReady: false, spoolerRunning: true });
        ctx.recorder.event('printer.spooler-failure', { rollback: r.receipt.rollback });
      }
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-HELPDESK-DRIVER-HUMAN-GATES', title: 'Secure desktop, stop latch and missing sub-captain never bypass the host verdict',
    async run(ctx) {
      const secure = await desktop(ctx, 'secure');
      assert.equal(secure.receipt.card?.reason, 'needs-human');
      assert.ok(!secure.calls.includes('pnputil:reinstall'));
      const stopped = await desktop(ctx, 'stopped');
      assert.equal(stopped.receipt.card?.reason, 'stopped');
      assert.equal(stopped.receipt.rollback, 'held');
      assert.ok(!stopped.calls.includes('restart') && !stopped.calls.includes('pnputil:restore'));
      const unbound = await desktop(ctx, 'none', false);
      assert.equal(unbound.receipt.card?.reason, 'needs-WIN-PS-FANOUT-SUBCAPTAIN');
      assert.deepEqual(unbound.calls, []);
      ctx.recorder.event('printer.human-gates', { secure: secure.receipt.outcome, stopped: stopped.receipt.rollback });
      return { ok: true };
    },
  },
];
