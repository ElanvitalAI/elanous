// 12-24 — a Windows PC without Git for Windows: the AI's Bash tool spawned a bare `bash`, which is the WSL entry in System32,
// so no command ran. The tool must take the shell that comes with the app, and say so when there is none.
import { expect, test } from 'bun:test';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundledGitPolicy } from '../../platform/default-shell.js';
import { dispatchBash } from './index.js';

const GIT_ROOT = 'C:\\Users\\kim\\AppData\\Local\\Elanous\\git';
const bundledSh = `${GIT_ROOT}\\${bundledGitPolicy().sh_rel.replaceAll('/', '\\')}`;
const wslEntry = 'C:\\Windows\\System32\\bash.exe';

async function run(files: string[], env: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), 'bash-tool-win-'));
  const calls: { file: string; args: string[]; options: SpawnOptions }[] = [];
  try {
    const result = await dispatchBash({ command: 'echo hello' }, { cwd, processDeps: {
      platform: 'win32', env: { PATH: 'C:\\Windows\\System32', ...env }, existsSync: path => files.includes(path), gitExecPath: () => undefined,
      spawn: (file, args, options): ChildProcess => { calls.push({ file, args, options }); return spawn('/bin/sh', args, { cwd }); },
    } });
    return { result, calls };
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

test('Windows without Git for Windows: the command runs in the shell that comes with the app, not in the WSL entry', async () => {
  const { result, calls } = await run([wslEntry, bundledSh], { [bundledGitPolicy().root]: GIT_ROOT });
  expect(calls.map(call => [call.file, ...call.args])).toEqual([[bundledSh, '-c', 'echo hello']]);
  expect(calls[0]!.options).toMatchObject({ windowsHide: true, detached: false });
  expect(result).toMatchObject({ exitCode: 0, stdout: 'hello\n' });
});

test('a nexus the app did not start (no bundled git folder in its environment) uses the copy the app made for this user', async () => {
  const { result, calls } = await run([wslEntry, bundledSh], { LOCALAPPDATA: 'C:\\Users\\kim\\AppData\\Local' });
  expect(calls.map(call => call.file)).toEqual([bundledSh]);
  expect(result.exitCode).toBe(0);
});

test('Windows with no script shell at all: nothing is started and the answer says what is missing', async () => {
  const { result, calls } = await run([wslEntry], {});
  expect(calls).toEqual([]);
  expect(result.exitCode).toBe(127);
  expect(result.stderr.length).toBeGreaterThan(0);
});

test.skipIf(process.platform === 'win32')('elsewhere the command still runs in bash', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'bash-tool-posix-'));
  try { expect((await dispatchBash({ command: 'echo ${BASH_VERSION:+bash}' }, { cwd })).stdout).toBe('bash\n'); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
});
