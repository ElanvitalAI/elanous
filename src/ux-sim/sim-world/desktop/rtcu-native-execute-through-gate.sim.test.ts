import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runNativeExecuteThroughGate, simWorldScenarios, type Drive } from './rtcu-native-execute-through-gate.js';

const context = (universeRoot: string, seed: number, events: string[]) =>
  ({ universeRoot, seed, recorder: { event: (name: string) => { events.push(name); } } }) as unknown as SimWorldScenarioContext;

/** Mutation: skip the supervisor gate and hand every planned command straight to the host's execute. */
const bypassDrive: Drive = async (host, input) => {
  const signal = new AbortController().signal;
  const session = await host.bind({ type: 'session.create', data: { mode: 'dry-run', target_app: input.target_app } }, signal);
  for (const envelope of await session.commands(7) as { data: { cmds: Record<string, unknown>[] } }[])
    for (const cmd of envelope.data.cmds) await session.execute(cmd, signal).catch(() => undefined);
  await session.close();
  return { outcome: 'done', evidence: { stopReason: 'task completed' } };
};

test('RTCU-NATIVE-EXECUTE-THROUGH-GATE is registered in desktop and passes through the real adapter gate', async () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(({ id }) => id === 'RTCU-NATIVE-EXECUTE-THROUGH-GATE')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-native-'));
  const events: string[] = [];
  try {
    expect(await simWorldScenarios[0]!.run(context(universeRoot, 1, events))).toEqual({ ok: true });
    expect(events).toEqual(['rtcu-native.normal', 'rtcu-native.dangers', 'rtcu-native.abort', 'rtcu-native.fail-closed',
      'rtcu-native.applied-unrecorded', 'rtcu-native.after-unrecorded', 'rtcu-native.applied-unknown',
      'rtcu-native.mode-switch', 'rtcu-native.desktop-ledger']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

test('mutation RED: bypassing the supervisor gate lets a dangerous command reach host input', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-native-red-'));
  try {
    const outcome = await runNativeExecuteThroughGate(context(universeRoot, 1, []), bypassDrive);
    expect(outcome.ok).toBe(false);
    expect((outcome as { reason?: string }).reason).toContain('dangerous command reached host input');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

test('mutation RED: an applied input whose ledger row failed must not be reported as not applied', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-native-red2-'));
  // The pre-fix shape: a ledger fault turned into «not applied», which a caller may retry.
  const misreport = (reply: unknown) => {
    const row = reply as Record<string, unknown>;
    return row.status === 'applied-unrecorded' ? { cmd_id: row.cmd_id, ok: false, reason: 'ledger fault' } : reply;
  };
  try {
    const outcome = await runNativeExecuteThroughGate(context(universeRoot, 1, []), undefined, misreport);
    expect(outcome.ok).toBe(false);
    expect((outcome as { reason?: string }).reason).toContain('applied input reported as not applied');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

test('mutation RED: a backend failure after delivery started must not be reported as retryable not-applied', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-native-red3-'));
  // The pre-fix shape: afterApply(false) turned a started-then-failed input into a retryable not-applied.
  const misreport = (reply: unknown) => {
    const row = reply as Record<string, unknown>;
    return row.status === 'applied-unknown'
      ? { ...row, status: 'not-applied', applied: false, retry: true } : reply;
  };
  try {
    const outcome = await runNativeExecuteThroughGate(context(universeRoot, 1, []), undefined, misreport);
    expect(outcome.ok).toBe(false);
    expect((outcome as { reason?: string }).reason).toContain('partial input reported as retryable');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);
