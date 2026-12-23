import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATIC_TOOLS, staticToolBinDir } from '../../src/cli/doctor-static-tools.js';
import { loadHandSpawnPolicy } from '../../src/kit/hand-spawn/policy.js';
import { workerCodexSetup } from './golden-worker.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'worker-codex-')); roots.push(home);
  const bin = staticToolBinDir({}, home), external = join(home, 'external');
  mkdirSync(bin, { recursive: true }); mkdirSync(external);
  const program = (path: string, output: string) => writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`, { mode: 0o755 });
  const old = join(bin, 'codex'), current = join(external, 'codex');
  program(old, `codex-cli ${STATIC_TOOLS.codex.version}`);
  program(current, `codex-cli ${loadHandSpawnPolicy().codex.pinVersion}`);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${bin}:${external}:${process.env.PATH}` };
  delete env.ELANOUS_INSTALL_PREFIX; delete env.XDG_DATA_HOME;
  const run = () => new Promise<number | null>((resolve, reject) => {
    const child = spawn('bash', ['-eo', 'pipefail', '-c', workerCodexSetup()], { env, stdio: 'ignore' });
    child.on('error', reject); child.on('exit', resolve);
  });
  return { old, current, program, run };
}

test('the image copy can be retired concurrently, repeatedly, and after backup creation', async () => {
  const f = fixture();
  linkSync(f.old, `${f.old}.image-${STATIC_TOOLS.codex.version}`); // a previous attempt stopped after its backup
  expect(await Promise.all([f.run(), f.run()])).toEqual([0, 0]);
  expect(existsSync(f.old)).toBe(false);
  expect(await f.run()).toBe(0);
  expect(existsSync(`${f.old}.image-${STATIC_TOOLS.codex.version}`)).toBe(true);
});

test('unreadable and unrelated image executables never disappear or pass', async () => {
  for (const output of ['', 'unknown', 'broken', `codex-cli ${loadHandSpawnPolicy().codex.pinVersion}\nbroken`]) {
    const f = fixture(); f.program(f.old, output);
    expect(await f.run()).not.toBe(0); expect(existsSync(f.old)).toBe(true);
  }
});

test('a current executable in the image directory is retained', async () => {
  const f = fixture(); f.program(f.old, `codex-cli ${loadHandSpawnPolicy().codex.pinVersion}`);
  expect(await f.run()).toBe(0); expect(existsSync(f.old)).toBe(true);
});
