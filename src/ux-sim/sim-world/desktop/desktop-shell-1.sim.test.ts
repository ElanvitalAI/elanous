import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-shell-1';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { classifySimWorldOutcome, judgeSimWorldScenario } from '../expect.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { probeDaemon } from '../../../desktop/daemon-health.js';
import { RouteRecovery } from '../../../desktop/route-recovery.js';

test('desktop scene pack resolves through SimKit', () => {
  expect(resolveSimKitPackRef('desktop/desktop-shell-1')).toEqual({
    ref: 'desktop/desktop-shell-1', world: 'desktop', scenes: ['DESKTOP-SHELL-1'], kind: 'shard',
  });
});

test('desktop pack and red expectation load with the exact registered reason', () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.filter(row => row.id === 'DESKTOP-SHELL-1')).toEqual([{ id: 'DESKTOP-SHELL-1', module: 'src/ux-sim/sim-world/desktop/desktop-shell-1.ts' }]);
  const table = readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'));
  const row = table.entries['desktop/DESKTOP-SHELL-1'];
  expect(row).toEqual({ expect: 'red', reason: 'The PTY resizes to 30x6 after input from a larger viewer despite an attached 20x4 viewer. Reproducible build, Electron window grid, daemon window and export recovery, process and toggle invariants, and S-scale window remain unmeasured.', redReason: 'two viewers do not retain the smaller terminal size' });
  expect(judgeSimWorldScenario({ expected: row!.expect, redReason: row!.redReason ?? null, actual: 'fail', observedReason: 'two viewers do not retain the smaller terminal size', previouslyGreen: false, promote: false })).toBe('xfail');
  expect(judgeSimWorldScenario({ expected: row!.expect, redReason: row!.redReason ?? null, actual: 'fail', observedReason: 'unrelated failure', previouslyGreen: false, promote: false })).toBe('wrong-reason-red');
});

test('daemon identity and route survive a down and recovery cycle', async () => {
  const route = new RouteRecovery();
  expect(route.current()).toBe('/app/chat');
  route.requested('/app/term?tab=2#view');
  const baseUrl = 'http://127.0.0.1:1234/';
  const urls: string[] = [];
  const fetchImpl = async (url: string) => {
    urls.push(url);
    if (urls.length === 2) throw new Error('offline');
    return Response.json({ ok: true, nexusVersion: '0.4.5' });
  };
  expect(await probeDaemon({ baseUrl, fetchImpl })).toEqual({ state: 'up', version: '0.4.5' });
  expect(await probeDaemon({ baseUrl, fetchImpl })).toEqual({ state: 'down' });
  expect(route.current()).toBe('/app/term?tab=2#view');
  expect(await probeDaemon({ baseUrl, fetchImpl })).toEqual({ state: 'up', version: '0.4.5' });
  expect(urls).toEqual(['http://127.0.0.1:1234/v1/health', 'http://127.0.0.1:1234/v1/health', 'http://127.0.0.1:1234/v1/health']);
  expect(await probeDaemon({ baseUrl, fetchImpl: async () => Response.json({ ok: true }) })).toEqual({ state: 'not-elanous' });
});

test('the actual libghostty grid is checked, while unmeasured scenarios cannot pass', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-shell-scene-'));
  const events: Array<{ name: string; data: unknown }> = [];
  const priorTmp = process.env.TMPDIR;
  try {
    if (process.platform === 'linux') {
      const deepTmp = join(universeRoot, 'a'.repeat(120));
      mkdirSync(deepTmp);
      process.env.TMPDIR = deepTmp;
    }
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: false, reason: 'two viewers do not retain the smaller terminal size', diff: 'expected 20x4 after larger viewer input' });
    const actual = classifySimWorldOutcome(result);
    expect(judgeSimWorldScenario({ expected: 'red', redReason: 'two viewers do not retain the smaller terminal size', actual: actual.actual, observedReason: actual.reason, previouslyGreen: false, promote: false })).toBe('xfail');
    expect(events[0]).toEqual({ name: 'desktop-shell.grid', data: { ok: true, rows: ['RB한x', 'IG', '', ''], alternate: ['ALT', '', '', ''], restored: ['RB한x', 'IG', '', ''] } });
    expect(events[1]?.name).toBe('desktop-shell.canvas');
    expect((events[1]?.data as { ok: boolean }).ok).toBe(true);
    expect(events[2]).toEqual({ name: 'desktop-shell.stream', data: { reconnect: true, twoViewers: true, smallerViewerSize: false, actualSize: { cols: 30, rows: 6 }, approval: true, approvalObservation: { held: true, status: 200, exitCode: 0, writes: '⇢ mcp-stdio:scene8 · rm -rf build\r', secondStatus: 409, approved: true, executedAudit: 1 }, ack: true } });
    expect(events[3]).toEqual({ name: 'desktop-shell.daemon-probe', data: { before: 'up', down: 'down', after: 'up', route: '/app/term?tab=2#view', ok: true } });
    expect(events[4]).toEqual({ name: 'desktop-shell.dependencies', data: { directXterm: [], lockXterm: [], bunLockXterm: false, ok: true } });
    expect(events[5]).toEqual({ name: 'desktop-shell.abi-version', data: { abi: '1.0.2', versionFile: '1.0.2', ok: true } });
    expect(events[6]).toEqual({ name: 'desktop-shell.unmeasured', data: { scenarios: ['reproducible-build', 'electron-grid', 'daemon-window-and-export', 'no-new-process-or-toggle', 's-scale-window'] } });
  } finally {
    if (priorTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = priorTmp;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 15000);
