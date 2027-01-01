import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchPtyShellTool } from '../boot/daemon-tools/pty-shell.js';
import { capsuleTools, endBodyShells, type ToolSet } from './capsule-tools.js';

// 1 January: three finished helpers held their seat for hours. Each program waited for a `bash` that it had opened while its turn was ending.
const none: ToolSet = { specs: [], dispatch: async () => null };
const open = async () => ((await dispatchPtyShellTool('PtyShellList', {}) as { output: string }).output.match(/pty_\w+/gu) ?? []).length;
const shell = { cmd: process.platform === 'win32' ? 'cmd.exe' : 'sh' };

test.each(['before', 'while'] as const)('a shell opened %s the turn ends is ended with it', async when => {
  const cwd = mkdtempSync(join(tmpdir(), 'shells-end-'));
  try {
    const tools = capsuleTools('L2b', cwd, none), start = tools.dispatch('PtyShellStart', shell);
    if (when === 'before') expect(JSON.stringify(await start)).toContain('status=running');
    await endBodyShells(cwd);
    const answer = JSON.stringify(await start);
    if (when === 'while') expect(answer).toContain('has ended');
    expect(await open()).toBe(0);
    // The next turn in the same folder opens its own and keeps it.
    expect(JSON.stringify(await tools.dispatch('PtyShellStart', shell))).toContain('status=running');
    expect(await open()).toBe(1);
    await endBodyShells(cwd);
    expect(await open()).toBe(0);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 30_000);
