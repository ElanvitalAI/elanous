import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore } from '../els/core.js';
import { emptyJournal } from '../els/space.js';
import { driveHandUpdate } from '../ux-sim/sim-world/fleet/hand-codex-autoupdate-exit.js';

for (const mode of ['recover', 'repeat', 'ordinary'] as const) {
  test('Codex hand startup: ' + mode, async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-codex-autoupdate-'));
    try {
      const result = await driveHandUpdate(root, mode);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('els read waits for the final frame when the PTY has already exited', async () => {
  let journal = emptyJournal();
  let onExit: (() => void) | undefined;
  let finishFrame!: (screen: string) => void;
  const frame = new Promise<string>(resolve => { finishFrame = resolve; });
  const core = createElsCore({
    load: () => journal,
    save: next => { journal = next; },
    spawn: () => ({
      id: 'update-pty',
      isAlive: () => true,
      write() {},
      async writeAll() {},
      bracketedPasteEnabled: () => false,
      renderScreen: () => frame,
      onExit: callback => { onExit = callback; },
      kill() {},
    }),
  });
  const root = mkdtempSync(join(tmpdir(), 'hand-codex-screen-'));
  try {
    expect(core.start()).toBeUndefined();
    const opened = core.newPane({ ws: 'sim', cwd: root, command: ['codex'] });
    expect(opened.exitCode).toBe(0);
    const { pane } = JSON.parse(opened.message) as { pane: string };
    onExit!();
    expect(JSON.parse((await core.status(pane)).message).state).toBe('exited');
    const pending = core.readScreen(pane);
    const lastFrame = 'Update ran successfully! Please restart Codex.';
    finishFrame(lastFrame);
    expect((await pending).message).toBe(lastFrame);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
