// 12-22: the pool's codex body ran on the host's own ~/.codex, the account that bills paid credits.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexCommand, codexLoginShell, type CodexPoolLogin } from './fleet-pool-cli-body.js';

/** What a codex on a host with these managed logins is started with. */
function start(login: CodexPoolLogin, managed: readonly string[]): { code: number | null; out: string; err: string } {
  const home = mkdtempSync(join(tmpdir(), 'pool-codex-'));
  try {
    for (const a of managed) {
      const dir = join(home, '.elanous/remote-parent-credentials/cli-mirror/codex-accounts', a);
      mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'auth.json'), '{}');
    }
    const bin = join(home, 'codex');
    writeFileSync(bin, '#!/bin/sh\necho "home=${CODEX_HOME:-own}"\nfor a in "$@"; do echo "[$a]"; done\n'); chmodSync(bin, 0o755);
    const r = spawnSync('/bin/sh', ['-c', `${codexLoginShell(login)}\n${codexCommand(['OPENAI_API_KEY'], ['codex', 'exec', '--', "it's a prompt"])}`],
      { env: { HOME: home, PATH: `${home}:/usr/bin:/bin` }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout.replaceAll(home, '~'), err: r.stderr };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

describe('fleet pool codex login', () => {
  const refused = { accounts: [{ account: 'third', model: 'm-3' }, { account: 'team', model: 'm-1' }], ownAllowed: false };
  test('the first account is not on this host: the next one runs, on its own model', () => {
    const r = start(refused, ['team']);
    expect(r.out).toBe("home=~/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/team\n[exec]\n[-m]\n[m-1]\n[--]\n[it's a prompt]\n");
  });
  test('both are there: the first one, on its model', () => {
    expect(start(refused, ['team', 'third']).out).toBe("home=~/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/third\n[exec]\n[-m]\n[m-3]\n[--]\n[it's a prompt]\n");
  });
  test('no managed login and the host\'s own account refused: codex is not started', () => {
    const r = start(refused, []);
    expect({ code: r.code, out: r.out }).toEqual({ code: 125, out: '' });
    expect(r.err).toContain('no allowed login');
  });
  test('nothing is refused: the person\'s own login and the CLI\'s own model', () => {
    expect(start({ accounts: [], ownAllowed: true }, []).out).toBe("home=own\n[exec]\n[--]\n[it's a prompt]\n");
  });
});
