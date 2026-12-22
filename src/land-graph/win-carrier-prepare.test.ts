import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carrierShare } from './win-scenario-prlctl-transport.js';
import { prlTransportOptions } from './win-receipt-runner-policy.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/GOAL-WIN-PRL-CARRIER-READY-PROOF.js';
test.skipIf(process.platform === 'win32')('WIN-PRL-CARRIER-READY: real prepare/probe/merged entry points with fake prlctl', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carrier-ready-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('runtime ZIP transfer passes a filename to scp, never bundle bytes on stdin', () => {
  const calls: { cmd: string; args: string[]; input: unknown }[] = [];
  const spawn = (cmd: string, args: string[], options: { input?: unknown }) => {
    calls.push({ cmd, args, input: options.input }); return { status: 0, stdout: '' };
  };
  const share = carrierShare('sim-carrier', prlTransportOptions().share, spawn as never);
  share.putFile!('bundle.zip', join(tmpdir(), 'app folder.zip'));
  expect(calls.map(c => c.cmd)).toEqual(['ssh', 'scp']);
  expect(calls[1]!.args).toContain(join(tmpdir(), 'app folder.zip'));
  expect(calls.every(c => c.input === undefined)).toBe(true);
});
