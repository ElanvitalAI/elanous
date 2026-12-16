import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createNativeHost, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { scriptShell } from '../../../platform/default-shell.js';
import { fakeEnv } from '../../simkit/fake-env.js';
import type { SimWorldScenario } from '../types.js';

const resourcesPath = 'C:\\App\\resources';
const git = 'C:\\App\\resources\\mingit\\cmd\\git.exe';
const sh = 'C:\\App\\resources\\mingit\\usr\\bin\\sh.exe';

function launch(files: string[], PATH = 'C:\\Windows') {
  const home = mkdtempSync(join(tmpdir(), 'git-bundle-'));
  const existsSync = (path: string) => files.includes(path);
  const captured: NodeJS.ProcessEnv[] = [];
  try {
    const host = createNativeHost({
      home, localAppData: home, policy: firstRunPolicy(), resourcesPath, shellExists: existsSync,
      env: fakeEnv({ PATH, ProgramFiles: 'C:\\Program Files' }),
      spawnImpl: ((_bin: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
        captured.push(options.env);
        return Object.assign(new EventEmitter(), { unref() {} });
      }) as unknown as Spawn,
    });
    mkdirSync(dirname(host.shimPath), { recursive: true });
    writeFileSync(host.shimPath, 'rem elanous-wrapper\r\n"C:\\bun.exe" "%~dp0cli.js" %*\r\n');
    assert.ok(host.start());
    const [env] = captured;
    assert.ok(env);
    return { env, shell: scriptShell({ platform: 'win32', env, existsSync, gitExecPath: () => undefined }) };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-GIT-BUNDLE',
    title: 'Native daemon inherits bundled Git and resolves MinGit sh',
    async run(ctx) {
      const { env, shell } = launch([git, sh]);
      assert.equal(env.PATH, 'C:\\App\\resources\\mingit\\cmd;C:\\Windows');
      assert.equal(env.ELANOUS_BUNDLED_GIT_DIR, 'C:\\App\\resources\\mingit');
      assert.ok(shell.found);
      const argv = [shell.path, ...shell.args, 'echo ok'];
      assert.deepEqual(argv, [sh, '-c', 'echo ok']);
      ctx.recorder.event('git.bundle', { argv, path: env.PATH });
      return { ok: true };
    },
  },
  {
    id: 'WIN-GIT-BUNDLE-EDGES',
    title: 'Prefer system Git, report missing sh and reject a mismatched archive',
    async run(ctx) {
      const path = 'C:\\Program Files\\Git\\cmd;C:\\Windows';
      const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
      const system = launch([git, sh, 'C:\\Program Files\\Git\\cmd\\git.exe', bash], path);
      assert.equal(system.env.PATH, path);
      assert.deepEqual(system.shell, { found: true, path: bash, args: ['-c'] });
      assert.deepEqual(launch([git]).shell, { found: false, reason: 'needs-sh' });
      const missing = launch([]);
      assert.equal(missing.env.PATH, 'C:\\Windows');
      assert.deepEqual(missing.shell, { found: false, reason: 'needs-sh' });

      const dir = mkdtempSync(join(tmpdir(), 'git-zip-'));
      try {
        const zip = join(dir, 'empty.zip');
        // A valid zero-entry ZIP (end-of-central-directory record).
        writeFileSync(zip, Buffer.from('504b0506000000000000000000000000000000000000', 'hex'));
        const script = join(import.meta.dir, '../../../../apps/desktop/scripts/fetch-mingit.ts');
        const result = Bun.spawnSync([process.execPath, script, zip], { cwd: dir });
        assert.equal(result.exitCode, 1);
        const reason = result.stderr.toString().trim();
        assert.equal(reason, 'MinGit: SHA-256 mismatch');
        ctx.recorder.event('git.edges', { path: system.env.PATH, reason, rc: result.exitCode });
      } finally { rmSync(dir, { recursive: true, force: true }); }
      return { ok: true };
    },
  },
];
