import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

// Opt-in: uses the real localhost sshd and the actual CLI at both ends. The ssh
// wrapper rejects every other destination and injects the remote isolated universe.
// Both endpoints still share one kernel and OS account. The sender fixture issues a
// grant for a Bun process directly, bypassing the human TTY/Claude preflight; it
// is not evidence of a real human-issued Claude grant or independent hosts.
(process.env.ELANOUS_TEST_LOCAL_SSH === '1' ? test : test.skip)('CLI forwards a verified caller through real SSH to the remote CLI', async () => {
  const home = mkdtempSync(join(tmpdir(), 'proxy-forward-e2e-'));
  try {
    const senderHome = join(home, 'sender-home');
    const receiverHome = join(home, 'receiver-home');
    const dir = join(senderHome, '.elanous', 'proxy');
    const receiverDir = join(receiverHome, '.elanous', 'proxy');
    mkdirSync(dir, { recursive: true });
    mkdirSync(receiverDir, { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(receiverDir, 'ssh-verify.pem'), publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(dir, 'ssh-target'), 'localhost\n', { mode: 0o600 });
    const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
    const entry = new URL('../../bin/elanous.mjs', import.meta.url).pathname;
    const identity = new URL('./proxy-identity.ts', import.meta.url).pathname;
    const output = join(home, 'remote-result');
    const remote = join(home, 'remote.ts');
    writeFileSync(remote, `
      import { mock } from 'bun:test';
      import * as os from 'node:os';
      import { writeFileSync } from 'node:fs';
      const user = os.userInfo();
      writeFileSync(${JSON.stringify(join(home, 'remote-pid'))}, String(process.pid));
      mock.module('node:os', () => ({ ...os, homedir: () => ${JSON.stringify(receiverHome)}, userInfo: () => ({ ...user, homedir: ${JSON.stringify(receiverHome)} }) }));
      await import(${JSON.stringify(entry)});
    `);
    writeFileSync(join(home, 'eln'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(remote)} "$@" > ${quote(output)}\n`, { mode: 0o700 });
    const prefix = `PATH=${quote(`${home}:/usr/bin:/bin`)} HOME=${quote(receiverHome)} ELANOUS_STATE_DIR=${quote(join(receiverHome, '.elanous'))} ELANOUS_CONFIG_DIR=${quote(join(receiverHome, '.elanous'))} ELANOUS_TEST=1 `;
    // Only the fixed ssh argv emitted by spawnElanousSshSync is accepted.
    writeFileSync(join(home, 'ssh'), `#!/bin/sh\n[ "$1" = -o ] && [ "$2" = BatchMode=yes ] && [ "$3" = -o ] && [ "$4" = StrictHostKeyChecking=yes ] && [ "$5" = localhost ] && [ "$#" = 6 ] || exit 93\nprintf called >> ${quote(join(home, 'ssh-called'))}\n[ ! -f ${quote(join(home, 'fail-ssh'))} ] || exit 47\nexec /usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes localhost ${quote(prefix)}"$6"\n`, { mode: 0o700 });
    const sender = join(home, 'sender.ts');
    writeFileSync(sender, `
      import { mock } from 'bun:test';
      import * as os from 'node:os';
      import { writeFileSync } from 'node:fs';
      const user = os.userInfo();
      mock.module('node:os', () => ({ ...os, homedir: () => ${JSON.stringify(senderHome)}, userInfo: () => ({ ...user, homedir: ${JSON.stringify(senderHome)} }) }));
      const actual = await import(${JSON.stringify(identity)});
      writeFileSync(${JSON.stringify(join(home, 'sender-pid'))}, String(process.pid));
      let runtime = actual.defaultProcLookup()(process.pid);
      if (process.env.GRANT_MODE === 'runtime-gone') {
        const dead = Bun.spawn(['/bin/sleep', '60']);
        runtime = actual.defaultProcLookup()(dead.pid);
        dead.kill();
        await dead.exited;
      }
      if (!runtime) throw new Error('no process lookup');
      const now = Date.now();
      // Exercise the real grant/audit writer but deliberately bypass CLI preflight.
      actual.writeProxyGrant(${JSON.stringify(join(senderHome, '.elanous'))}, runtime,
        process.env.GRANT_MODE === 'expired' ? now - actual.PROXY_GRANT_TTL_MS - 1000 : now);
      if (process.env.GRANT_MODE === 'revoked') actual.revokeProxyGrant(${JSON.stringify(join(senderHome, '.elanous'))});
      mock.module(${JSON.stringify(identity)}, () => ({ ...actual, proxyStateRoot: () => ${JSON.stringify(join(senderHome, '.elanous'))} }));
      // Forwarding rejects the isolated state override injected by the test launcher.
      delete process.env.ELANOUS_STATE_DIR;
      await import(${JSON.stringify(entry)});
    `);
    const child = await simCli(['proxy', 'status', 'CLAUDE-OP', '--json'], {
      mode: 'spawn', entrypoint: sender, injectTestFlag: false, allowPaths: [['proxy', 'status']], stateRoot: join(senderHome, '.elanous'),
      cwd: home, env: { PATH: `${home}:/usr/bin:/bin`, HOME: home, ELANOUS_TRACK: 'CLAUDE-OP' },
    });
    expect({ code: child.exitCode, stderr: child.stderr.toString() }).toEqual({ code: 0, stderr: '' });
    expect(readFileSync(join(home, 'ssh-called'), 'utf8')).toBe('called');
    expect(JSON.parse(readFileSync(output, 'utf8')).thisProcess).toBe('proxy');
    expect(Number(readFileSync(join(home, 'sender-pid'), 'utf8'))).not.toBe(Number(readFileSync(join(home, 'remote-pid'), 'utf8')));
    // An actual permitted CLI operation is audited on the receiving host.
    const run = (mode: string) => simCli(['land', 'unhold', '987654321'], {
      mode: 'spawn', entrypoint: sender, injectTestFlag: false, allowPaths: [['land', 'unhold']], stateRoot: join(senderHome, '.elanous'),
      cwd: home, env: { PATH: `${home}:/usr/bin:/bin`, HOME: senderHome, ELANOUS_TRACK: 'CLAUDE-OP', GRANT_MODE: mode },
    });
    const allowed = await run('live');
    expect({ code: allowed.exitCode, stderr: allowed.stderr.toString() }).toEqual({ code: 0, stderr: '' });
    const rows = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const receiverAudit = join(receiverDir, 'audit.jsonl');
    expect(rows(receiverAudit)).toContainEqual(expect.objectContaining({ event: 'action', op: 'land-unhold', target: '#987654321', result: 'allowed' }));
    // Install a real JUD hold in the isolated receiver, then prove the forwarded
    // command is refused there (not merely by a simulated authorization call).
    const hold = await simCli(['land', 'hold', '987654321', '--reason', 'veto', '--by', 'JUD'], {
      mode: 'spawn', entrypoint: remote, injectTestFlag: false, allowPaths: [['land', 'hold']], stateRoot: join(receiverHome, '.elanous'),
      cwd: home, env: { PATH: `${home}:/usr/bin:/bin`, HOME: receiverHome, ELANOUS_TEST: '1', ELANOUS_CONFIG_DIR: join(receiverHome, '.elanous'), ELANOUS_TRACK: 'JUD' },
    });
    expect({ code: hold.exitCode, stderr: hold.stderr.toString() }).toEqual({ code: 0, stderr: '' });
    const judDenied = await run('live');
    expect(judDenied.exitCode).not.toBe(0);
    expect(judDenied.stderr.toString()).toContain('proxy never lifts a JUD hold');
    expect(rows(receiverAudit)).toContainEqual(expect.objectContaining({ event: 'refused', op: 'land-unhold', target: '#987654321', reason: 'jud-hold' }));
    // A failed remote revocation must not drop the sender's still-live grant.
    writeFileSync(join(home, 'fail-ssh'), '');
    const failedRevoke = await simCli(['proxy', 'revoke', 'CLAUDE-OP'], {
      mode: 'spawn', entrypoint: sender, injectTestFlag: false, allowPaths: [['proxy', 'revoke']], stateRoot: join(senderHome, '.elanous'),
      cwd: home, env: { PATH: `${home}:/usr/bin:/bin`, HOME: senderHome, ELANOUS_TRACK: 'CLAUDE-OP', GRANT_MODE: 'live' },
    });
    expect(failedRevoke.exitCode).toBe(47);
    expect(JSON.parse(readFileSync(join(senderHome, '.elanous', 'proxy', 'grants.json'), 'utf8'))['CLAUDE-OP']).toBeDefined();
    unlinkSync(join(home, 'fail-ssh'));

    // Revocation must cross the same real SSH boundary and be applied at the receiver
    // before the sender drops its local grant.
    const remoteRevoke = await simCli(['proxy', 'revoke', 'CLAUDE-OP'], {
      mode: 'spawn', entrypoint: sender, injectTestFlag: false, allowPaths: [['proxy', 'revoke']], stateRoot: join(senderHome, '.elanous'),
      cwd: home, env: { PATH: `${home}:/usr/bin:/bin`, HOME: senderHome, ELANOUS_TRACK: 'CLAUDE-OP', GRANT_MODE: 'live' },
    });
    expect({ code: remoteRevoke.exitCode, stderr: remoteRevoke.stderr.toString() }).toEqual({ code: 0, stderr: '' });
    expect(rows(receiverAudit)).toContainEqual(expect.objectContaining({ event: 'revoke', op: 'ssh-revoke', result: 'revoked' }));
    for (const [mode, reason] of [['runtime-gone', 'runtime-gone'], ['expired', 'expired'], ['revoked', 'no-grant']]) {
      const before = readFileSync(join(home, 'ssh-called'), 'utf8');
      const denied = await run(mode!);
      expect(denied.exitCode).not.toBe(0);
      expect(readFileSync(join(home, 'ssh-called'), 'utf8')).toBe(before);
      expect(rows(join(dir, 'audit.jsonl'))).toContainEqual(expect.objectContaining({ event: 'refused', op: 'land-unhold', target: '#987654321', reason }));
    }
    const senderRows = rows(join(dir, 'audit.jsonl'));
    const revoked = [...senderRows].reverse().find((row: { event: string }) => row.event === 'revoke');
    expect(revoked?.grantId).toBeTruthy();
    expect(senderRows).toContainEqual(expect.objectContaining({ event: 'grant', grantId: revoked.grantId }));
    expect(readFileSync(join(home, 'ssh-called'), 'utf8')).toBe('calledcalledcalledcalledcalled');
    writeFileSync(join(home, 'fail-ssh'), '');
    const failed = await simCli(['proxy', 'status', 'CLAUDE-OP', '--json'], {
      mode: 'spawn', entrypoint: sender, injectTestFlag: false, allowPaths: [['proxy', 'status']], stateRoot: join(senderHome, '.elanous'),
      cwd: home, env: { PATH: `${home}:/usr/bin:/bin`, HOME: home, ELANOUS_TRACK: 'CLAUDE-OP' },
    });
    expect(failed.exitCode).toBe(47);
    expect(readFileSync(join(home, 'ssh-called'), 'utf8')).toBe('calledcalledcalledcalledcalledcalled');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);
