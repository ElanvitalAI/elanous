// The Ubuntu a person already had on the PC is never taken for a new one by the WSL switch (12-30, read in the shipped kit): one
// failed `id -un`, a default user root or a name like «Kim.Lee» made a second Linux user and opened Ubuntu as that one; one failed
// `wsl -l -v` started an installation over it. The real kit runs in scripts/windows-setup-ubuntu.test.ps1 with only wsl.exe and the
// registry list mocked; the /etc/wsl.conf part runs here in a real shell.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptShell } from '../../../platform/default-shell.js';
import type { SimWorldScenario } from '../types.js';

const file = (name: string) => fileURLToPath(new URL(`../../../../scripts/${name}`, import.meta.url));
export const KIT_RUNS = ['ordinary-kim', 'kim-on-wsl-1', 'id-fails-once', 'id-fails', 'opens-as-root', 'opens-as-Kim.Lee', 'drives-elsewhere',
  'list-fails-once', 'list-fails', 'fresh', 'fresh-after-restart', 'other-ubuntu-after-ours'];

/** The kit's own lines for /etc/wsl.conf, on a file of the person: what it holds after one and after two runs, and the kept copy. */
export function wslConf(before: string, home: string): { after: string; again: string; kept: string } {
  const kit = readFileSync(file('windows-setup.ps1'), 'utf8').replaceAll('\r\n', '\n');
  const from = kit.indexOf('# The file as it was before Elanous'), to = kit.indexOf('\nloginctl enable-linger');
  assert.ok(from > 0 && to > from, 'the kit has no wsl.conf part');
  const conf = join(home, 'wsl.conf');
  const shell = scriptShell();
  assert.ok(shell.found);
  const run = () => {
    execFileSync(shell.path, [...shell.args, `set -e\nu=kim\n${kit.slice(from, to).replaceAll('/etc/wsl.conf', conf)}`]);
    return readFileSync(conf, 'utf8');
  };
  // ps1-encoding: not-ps1 fixture wsl.conf
  writeFileSync(conf, before);
  const after = run(), again = run();
  return { after, again, kept: existsSync(`${conf}.before-elanous`) ? readFileSync(`${conf}.before-elanous`, 'utf8') : '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-KEEPS-OWN-UBUNTU',
  title: 'The WSL switch leaves an Ubuntu it did not install as it is, or stops with a sentence',
  async run(ctx) {
    const home = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'own-ubuntu-'));
    try {
      const before = '# mine\n[automount]\nroot = /win/\n[user]\ndefault=kim\n[boot]\ncommand = service ssh start\n';
      const conf = wslConf(before, home);
      assert.equal(conf.kept, before);
      assert.equal(conf.after, '# mine\n[automount]\nroot = /win/\n[user]\ndefault=kim\n[boot]\ncommand = service ssh start\nsystemd=true\n');
      assert.equal(conf.again.trim().split('\n').sort().join('\n'), conf.after.trim().split('\n').sort().join('\n'));
      ctx.recorder.event('win.kit.wsl-conf', { kept: true });

      const shell = (process.platform === 'win32' ? ['powershell.exe'] : ['pwsh'])
        .find(name => spawnSync(name, ['-NoProfile', '-Command', 'exit 0']).status === 0);
      if (!shell) return { ok: false, diff: 'tool missing: pwsh' };
      const run = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file('windows-setup-ubuntu.test.ps1'),
        '-KitPath', file('windows-setup.ps1')], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
      const said = run.stdout.trim().split(/\r?\n/);
      ctx.recorder.event('win.kit.own-ubuntu', { runs: said.length });
      return run.status === 0 && said.join() === KIT_RUNS.map(name => `ok ${name}`).join()
        ? { ok: true } : { ok: false, diff: `${run.stdout}${run.stderr}`.slice(0, 2000) };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
