import { expect, test } from 'bun:test';
import { startPty, unregisterPty } from '../../../pty-shell/registry.js';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-pty-scenes.js';

test('startPty forwards the Windows argv to a per-session Bun.spawn boundary', async () => {
  let seen: string[] = [];
  const handle = startPty({
    cmd: 'C:\\fixture\\codex.cmd', args: ['--version'], exactEnv: true,
    bunSpawnForTesting(argv) {
      seen = argv;
      return { pid: process.pid, terminal: { closed: true, resize() {}, write: () => 0 },
        kill() {}, exited: Promise.resolve(0) };
    },
  });
  try {
    await Promise.resolve();
    expect(seen).toEqual(['C:\\fixture\\codex.cmd', '--version']);
    expect(handle.exitCode).toBe(0);
  } finally { unregisterPty(handle.id); }
});

for (const seed of [1, 2, 3]) {
  test(`WIN-PTY-SCENES and EDGES, seed ${seed}`, async () => {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    for (const scenario of simWorldScenarios) {
      expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy',
        seed, universeRoot: process.cwd(), random: () => 0, recorder,
        readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()),
        device: () => { throw new Error('no device'); } })).toEqual({ ok: true });
    }
    expect(events).toEqual([...Array(5).fill('win.pty.exit'), 'win.pty.mouse-ignored', 'win.pty.late-exit']);
  });
}
