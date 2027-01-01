import { expect, test } from 'bun:test';
import type { ChildProcessWithoutNullStreams, SpawnOptions, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawnCodexAppServer } from './codex-app-server-client.js';

test('Windows launches the resolved npm Codex wrapper through cmd.exe with piped stdio', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'codex npm wrapper ')));
  const bin = join(cwd, 'npm bin');
  const wrapper = join(bin, 'codex.cmd');
  mkdirSync(bin);
  writeFileSync(wrapper, '@echo off\r\n');
  writeFileSync(join(cwd, 'codex.cmd'), '@echo off\r\n');
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true,
  }) as unknown as ChildProcessWithoutNullStreams;
  const calls: unknown[] = [];
  try {
    const spawned = spawnCodexAppServer({
      platform: 'win32', cwd, codexBinary: 'codex', env: { PATH: bin, SystemRoot: 'C:\\Windows', ELANOUS_NEW_PRIVATE: 'no', ANTHROPIC_API_KEY: 'no', GITHUB_TOKEN: 'customer' },
      spawnImpl: ((command: string, args: readonly string[], options: SpawnOptions) => {
        expect(options.env?.ELANOUS_NEW_PRIVATE).toBeUndefined();
        expect(options.env?.ANTHROPIC_API_KEY).toBeUndefined();
        expect(options.env?.GITHUB_TOKEN).toBe('customer');
        calls.push({ command, args, stdio: options.stdio, verbatim: options.windowsVerbatimArguments });
        return child;
      }) as typeof spawn,
    });
    await spawned.client.close();
    expect(calls).toEqual([{
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/v:off', '/s', '/c', `""${wrapper}" "app-server" "-c" "features.code_mode_host=false""`],
      stdio: ['pipe', 'pipe', 'pipe'], verbatim: true,
    }]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
