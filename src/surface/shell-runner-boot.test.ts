import { expect, it, mock } from 'bun:test';
import { createBackgroundSurface } from '../shell-runner/background-surface.js';
import { createShellRegistry } from '../shell-runner/registry.js';
import type { ShellHandle } from '../shell-runner/types.js';
import {
  bootDashboardShellRunner,
  type DashboardShellRunnerBootDeps,
} from './shell-runner-boot.js';

type BootDeps = DashboardShellRunnerBootDeps<ShellHandle>;

it('installs the surface registry and publishes background rollups as handles come and go', () => {
  const initShellRegistry = mock((callbacks: Parameters<BootDeps['initShellRegistry']>[0]) => {
    return createShellRegistry({ ...callbacks, backgroundAfterMs: Infinity });
  });
  const wireShellRunnerSurface = mock<NonNullable<BootDeps['wireShellRunnerSurface']>>();
  const setShellRunnerDeps = mock<BootDeps['setShellRunnerDeps']>();
  const setLatestShellRollup = mock<BootDeps['setLatestShellRollup']>();
  const fileEngine = {};
  const deps: BootDeps = {
    createBackgroundSurface,
    initShellRegistry,
    wireShellRunnerSurface,
    createFileCaptureEngine: () => fileEngine,
    setShellRunnerDeps,
    setLatestShellRollup,
  };

  bootDashboardShellRunner(deps);
  const registryResult = initShellRegistry.mock.results[0];
  if (registryResult?.type !== 'return') throw new Error('Boot did not create a shell registry');
  const registry = registryResult.value;
  const handle: ShellHandle = {
    id: 'background-job',
    mode: 'bg',
    status: 'running',
    bookmark: { row: 0, col: 0, ts: 0, bytes: 0 },
    kill: () => {},
    background: () => false,
    promote: () => false,
    write: () => {},
    resize: () => {},
    onChunk: () => () => {},
    onBoundary: () => () => {},
    onStatus: () => () => {},
    result: Promise.resolve({
      stdout: { text: '' },
      stderr: { text: '' },
      aggregated: { text: '' },
      durationMs: 0,
      timedOut: false,
      interrupted: false,
      truncated: false,
      outcome: 'exit',
    }),
  };

  try {
    expect(wireShellRunnerSurface).toHaveBeenCalledTimes(1);
    expect(wireShellRunnerSurface.mock.calls[0][0].shellRegistry).toBe(registry);
    expect(setShellRunnerDeps).toHaveBeenCalledTimes(1);
    expect(setShellRunnerDeps.mock.calls[0][0].registry).toBe(registry);
    expect(setShellRunnerDeps.mock.calls[0][0].fileEngine).toBe(fileEngine);

    registry.register(handle);
    expect(setLatestShellRollup).toHaveBeenLastCalledWith({ running: 1, backgrounded: 0, background: 1 });

    registry.unregister(handle.id);
    expect(setLatestShellRollup).toHaveBeenLastCalledWith({ running: 0, backgrounded: 0, background: 0 });
  } finally {
    registry.unregister(handle.id);
    registry.dispose();
  }
});

it('loads the surface boot tests without the retired shell-runner shim', async () => {
  const source = await Bun.file(import.meta.path).text();
  expect(source).not.toMatch(/['"]\.\.\/dashboard\/shell-runner-boot(?:\.js|\.ts)?['"]/);
});
