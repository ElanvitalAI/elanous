// WIN-PWSH7-CHILD-FIRST — the .cjs door reads the pwsh runtime lock raw (it cannot import win-pwsh-runtime.ts: that module
// imports the door, and Electron's Node cannot require TypeScript). These pin its marker name and folder layout to the
// TypeScript exports, under Bun and under plain Node (the unbundled branch that reads the lock file beside the module).
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join, win32 } from 'node:path';
import { resolvePowerShell } from './win-powershell-child.cjs';
import { PWSH_RUNTIME_MARKER, pwshRuntimeArch, pwshRuntimeExe, pwshRuntimeLock, pwshRuntimeRoot } from './win-pwsh-runtime.js';

const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', ProgramFiles: 'C:\\Program Files', SystemRoot: 'C:\\Windows', PROCESSOR_ARCHITECTURE: 'ARM64' };

function markedFolder() {
  const lock = pwshRuntimeLock();
  const arch = pwshRuntimeArch(env);
  const dir = win32.join(pwshRuntimeRoot(env, lock)!, lock.version);
  const marker = { schema: 1, version: lock.version, arch, zipSha256: lock.arch[arch].sha256, manifestSha256: 'a'.repeat(64), files: 3, signer: lock.signer, verifiedAt: 'x' }; // 출처: #47711 표지 스키마(PwshRuntimeMarker · sha256 hex 64)
  return { lock, files: { [win32.join(dir, PWSH_RUNTIME_MARKER)]: JSON.stringify(marker), [win32.join(dir, 'pwsh.exe')]: 'MZ' } };
}

test('the door finds the user-scope runtime exactly where win-pwsh-runtime.ts puts it (marker name · folder · arch · ZIP SHA256)', () => {
  const { lock, files } = markedFolder();
  const fs = { readFileSync: (f: string) => { if (f in files) return files[f]!; throw new Error('ENOENT'); }, existsSync: (f: string) => f in files };
  const probe = () => { throw new Error('a marked runtime is used without a probe'); };
  expect(resolvePowerShell(env, { fs, probe })).toEqual({ file: pwshRuntimeExe(env, lock)!, version: lock.version });
});

test('plain Node (unbundled branch) reads the lock file beside the module and picks the same folder', () => {
  const node = Bun.which('node');
  if (!node) return; // plain Node is the npm postinstall runtime; Bun-only hosts cover the bundled branch above
  const { lock, files } = markedFolder();
  const script = `const c = require(${JSON.stringify(join(import.meta.dir, 'win-powershell-child.cjs'))});
const files = ${JSON.stringify(files)};
const fs = { readFileSync: f => { if (f in files) return files[f]; throw new Error('ENOENT'); }, existsSync: f => f in files };
console.log(JSON.stringify(c.resolvePowerShell(${JSON.stringify(env)}, { fs, probe: () => { throw new Error('probe'); } })));`;
  const r = spawnSync(node, ['-e', script], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  expect(JSON.parse(r.stdout)).toEqual({ file: pwshRuntimeExe(env, lock)!, version: lock.version });
});
