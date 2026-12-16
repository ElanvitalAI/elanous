import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { windowsKitCommand } from '../../../../apps/desktop/src/first-run-win.js';
import { isDeepStrictEqual } from 'node:util';
import { scriptShell } from '../../../platform/default-shell.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';

function spawnKit(command: string, args: string[]) {
  if (!isDeepStrictEqual([command, ...args], ['powershell.exe', '-NoProfile', '-ExecutionPolicy',
    'Bypass', '-NonInteractive', '-File', 'C:\\Setup Kit\\windows-setup.ps1'])) {
    return { status: 2, stdout: 'unexpected kit argv' };
  }
  return { status: 0, stdout: 'kit launched' };
}

async function observe() {
  const home = mkdtempSync(join(tmpdir(), 'kit-refresh-'));
  try {
    assert.deepEqual(spawnKit(...windowsKitCommand('C:\\Setup Kit\\windows-setup.ps1', false)),
      { status: 0, stdout: 'kit launched' });
    const env = { ...process.env, NODE_ENV: 'test' as const, HOME: home, CODEX_HOME: join(home, 'codex') };
    // ps1-encoding: not-ps1 auth JSON fixture
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ version: 1, providers: {
      anthropic: { tokens: { accessToken: crypto.randomUUID(), expiresAt: Date.now(), refreshToken: crypto.randomUUID() } },
      google: { tokens: { accessToken: crypto.randomUUID(), expiresAt: 1, refreshToken: ' ' } },
    } }), { mode: 0o600 });
    const status = spawnElanousSync(['--config-dir', home, 'login', 'status', '--json', '--refresh'], { stateDir: home, env, encoding: 'utf8' });
    assert.equal(status.status, 0);
    const rows = JSON.parse(String(status.stdout));
    assert.ok(JSON.stringify(rows) === JSON.stringify([
      { provider: 'anthropic', signedIn: false, refreshable: true }, { provider: 'google', signedIn: false },
    ]), 'unexpected provider sign-in flags');
    const kit = readFileSync(new URL('../../../../scripts/windows-setup.ps1', import.meta.url), 'utf8');
    const probe = kit.match(/^# Sign-in evidence[^]*?(?=^echo "systemd=)/m)?.[0];
    assert.ok(probe);
    const shell = scriptShell();
    assert.ok(shell.found);
    const script = `
getent() { printf 'test:x:1:1::%s:\\n' "$HOME"; }
su() { [ "$4" = 'eln login status --json --refresh' ] || return 1; printf '%s\\n' "$RESULT"; }
${probe}`;
    const output = execFileSync(shell.path, [...shell.args, script], {
      encoding: 'utf8', env: { NODE_ENV: 'test', HOME: home, PATH: process.env.PATH, RESULT: JSON.stringify(rows) },
    });
    const linux = Object.fromEntries(output.trim().split(/\r?\n/).map(line => line.split('=')));
    assert.deepEqual(linux, { elnstatus: 'known', signedin: '', signinstatus: 'FAIL' });
    return { signedIn: rows[0].signedIn, refreshable: rows[0].refreshable, result: linux.signinstatus };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-EDGES-1215-KIT',
  title: 'An expired refresh hint alone fails the kit SignIn check',
  async run(ctx) {
    ctx.recorder.event('windows.kit', await observe());
    return { ok: true };
  },
}];
