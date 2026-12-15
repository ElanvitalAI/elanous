import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

// No network or sshd: only the SSH executable is replaced. The sender and receiver
// run the real CLI in distinct processes with isolated home/state directories.
// The fixture writes a grant directly, not via the human/Claude grant preflight.
test('mocked SSH boundary forwards a signed invocation to the real remote CLI and rejects replay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'proxy-ssh-boundary-'));
  try {
    const senderHome = join(root, 'sender');
    const receiverHome = join(root, 'receiver');
    const senderDir = join(senderHome, '.elanous', 'proxy');
    const receiverDir = join(receiverHome, '.elanous', 'proxy');
    mkdirSync(senderDir, { recursive: true });
    mkdirSync(receiverDir, { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(senderDir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(receiverDir, 'ssh-verify.pem'), publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(senderDir, 'ssh-target'), 'fixture-host\n', { mode: 0o600 });
    const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
    const entry = new URL('../../bin/elanous.mjs', import.meta.url).pathname;
    const identity = new URL('./proxy-identity.ts', import.meta.url).pathname;
    const remote = join(root, 'remote.ts');
    writeFileSync(remote, `
      import { mock } from 'bun:test';
      import * as os from 'node:os';
      import { writeFileSync } from 'node:fs';
      const user = os.userInfo();
      mock.module('node:os', () => ({ ...os, homedir: () => ${JSON.stringify(receiverHome)}, userInfo: () => ({ ...user, homedir: ${JSON.stringify(receiverHome)} }) }));
      writeFileSync(${JSON.stringify(join(root, 'remote-pid'))}, String(process.pid));
      await import(${JSON.stringify(entry)});
    `);
    writeFileSync(join(root, 'eln'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(remote)} "$@"\n`, { mode: 0o700 });
    // Strictly constrain host and argv; never invoke a real SSH binary.
    writeFileSync(join(root, 'ssh'), `#!/bin/sh\n[ "$#" = 6 ] && [ "$1" = -o ] && [ "$2" = BatchMode=yes ] && [ "$3" = -o ] && [ "$4" = StrictHostKeyChecking=yes ] && [ "$5" = fixture-host ] || exit 93\nprintf '%s' "$6" > ${quote(join(root, 'remote-command'))}\nexport HOME=${quote(receiverHome)} ELANOUS_STATE_DIR=${quote(join(receiverHome, '.elanous'))} ELANOUS_CONFIG_DIR=${quote(join(receiverHome, '.elanous'))} ELANOUS_TEST=1\nexec /bin/sh -c "$6"\n`, { mode: 0o700 });
    const sender = join(root, 'sender.ts');
    writeFileSync(sender, `
      import { mock } from 'bun:test';
      import * as os from 'node:os';
      import { writeFileSync } from 'node:fs';
      const user = os.userInfo();
      mock.module('node:os', () => ({ ...os, homedir: () => ${JSON.stringify(senderHome)}, userInfo: () => ({ ...user, homedir: ${JSON.stringify(senderHome)} }) }));
      const actual = await import(${JSON.stringify(identity)});
      const runtime = actual.defaultProcLookup()(process.pid);
      if (!runtime) throw new Error('no process lookup');
      actual.writeProxyGrant(${JSON.stringify(join(senderHome, '.elanous'))}, runtime, Date.now());
      mock.module(${JSON.stringify(identity)}, () => ({ ...actual, proxyStateRoot: () => ${JSON.stringify(join(senderHome, '.elanous'))} }));
      writeFileSync(${JSON.stringify(join(root, 'sender-pid'))}, String(process.pid));
      // The launcher isolates its child, but forwarding intentionally rejects test state overrides.
      delete process.env.ELANOUS_STATE_DIR;
      await import(${JSON.stringify(entry)});
    `);
    const env = { PATH: `${root}:/usr/bin:/bin`, HOME: senderHome, ELANOUS_TRACK: 'CLAUDE-OP' };
    const first = await simCli(['proxy', 'status', 'CLAUDE-OP', '--json'], { mode: 'spawn', entrypoint: sender, injectTestFlag: false, allowPaths: [['proxy', 'status']], stateRoot: join(senderHome, '.elanous'), cwd: root, env });
    expect({ code: first.exitCode, stderr: first.stderr.toString() }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(first.stdout.toString()).thisProcess).toBe('proxy');
    expect(readFileSync(join(root, 'sender-pid'), 'utf8')).not.toBe(readFileSync(join(root, 'remote-pid'), 'utf8'));
    const command = readFileSync(join(root, 'remote-command'), 'utf8');
    const proof = command.match(/ELANOUS_PROXY_SSH_PROOF=['\"]?([^'\"\\s]+)/)?.[1];
    expect(proof).toBeTruthy();
    const replay = await simCli(['proxy', 'status', 'CLAUDE-OP', '--json'], {
      mode: 'spawn', entrypoint: remote, injectTestFlag: false, allowPaths: [['proxy', 'status']],
      stateRoot: join(receiverHome, '.elanous'), cwd: root,
      env: { PATH: env.PATH, HOME: receiverHome, ELANOUS_STATE_DIR: join(receiverHome, '.elanous'),
        ELANOUS_CONFIG_DIR: join(receiverHome, '.elanous'), ELANOUS_TEST: '1', ELANOUS_PROXY_SSH_PROOF: proof },
    });
    expect({ code: replay.exitCode, stderr: replay.stderr.toString() }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(replay.stdout.toString()).thisProcess).not.toBe('proxy');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
