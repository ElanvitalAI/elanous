import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistryBackend, type RegistryBackendDeps } from '../../../nexus/webterm/pty.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SHELL-ADAPTER-REPAIR',
  title: 'POSIX webterm respects an executable configured shell',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'webterm-shell-'));
    try {
      const bash = join(root, 'bash');
      const fish = join(root, 'fish');
      const blocked = join(root, 'blocked');
      for (const path of [bash, fish, blocked]) writeFileSync(path, '#!/bin/sh\n');
      chmodSync(bash, 0o755);
      chmodSync(fish, 0o755);
      chmodSync(blocked, 0o644);
      const envShell = '/bin/zsh';
      const spawn = (shellPath?: string) => {
        const starts: Array<{ cmd: string; args: readonly string[]; kind: string }> = [];
        const deps = {
          shellDeps: { platform: 'linux', env: { SHELL: envShell }, shellPath },
          startPty: (opts: { cmd: string; args: readonly string[]; kind: string }) => {
            starts.push({ cmd: opts.cmd, args: opts.args, kind: opts.kind });
            return { id: 'real-webterm-entry' };
          },
          onPtyEvent: () => () => {},
        } as unknown as RegistryBackendDeps;
        createRegistryBackend({ env: {} }, deps);
        assert.equal(starts.length, 1);
        return starts[0];
      };
      // C1/U1: two distinct executable paths through the shipped webterm backend.
      assert.deepEqual(spawn(bash), { cmd: bash, args: ['-l', '-i'], kind: 'webterm' });
      assert.deepEqual(spawn(fish), { cmd: fish, args: ['-l', '-i'], kind: 'webterm' });
      // E1: a non-executable explicit path and the ordinary no-override path fall back.
      assert.deepEqual(spawn(blocked), { cmd: envShell, args: ['-l', '-i'], kind: 'webterm' });
      assert.deepEqual(spawn(), { cmd: envShell, args: ['-l', '-i'], kind: 'webterm' });
      ctx.recorder.event('shell.adapter.repair', { bash, fish, envShell });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
