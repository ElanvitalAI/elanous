import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// Only the disposable child patches fs, before loading any writer.
async function probe(platform: NodeJS.Platform, fault: string) {
  const fs: typeof import('node:fs') = require('node:fs');
  const nativeWindows = process.platform === 'win32';
  // A redirected TEMP may live outside the Windows profile. Keep the real profile boundary on Windows.
  const base = nativeWindows ? process.env.USERPROFILE : tmpdir();
  assert.ok(base, 'missing Windows profile');
  const fixture = fs.realpathSync(fs.mkdtempSync(join(base, 'writer-sync-')));
  if (!nativeWindows && platform === 'win32') process.env.USERPROFILE = fixture;
  const mixedCase = fault === 'env-case';
  const directory = fs.mkdtempSync(join(fixture, 'Policy-'));
  const root = mixedCase && nativeWindows ? directory.toLowerCase() : directory;
  if (mixedCase && !nativeWindows) {
    // Emulate Windows returning different casing without changing the POSIX fixture on disk.
    const original = fs.realpathSync;
    const canonical = (path: string) => path === root ? root.toLowerCase() : original(path);
    fs.realpathSync = Object.assign(canonical, { native: canonical }) as typeof fs.realpathSync;
  }
  const ledger = join(root, 'requests.jsonl');
  const events: string[] = [];
  const verified: string[] = [];
  const modes = new Map<number, string | number>();
  const { openSync, fsyncSync, renameSync } = fs;
  fs.openSync = (path, flags, mode) => {
    const fd = openSync(path, flags, mode);
    modes.set(fd, flags);
    return fd;
  };
  fs.renameSync = (from, to) => {
    if (to === ledger) {
      assert.ok(String(from).startsWith(ledger + '.') && String(from).endsWith('.tmp'));
      events.push('rename');
    }
    renameSync(from, to);
    if (to === join(root, 'auto.json')) events.push('relay-rename');
  };
  fs.fsyncSync = fd => {
    const directory = fs.fstatSync(fd).isDirectory();
    const flags = modes.get(fd);
    const readonly = typeof flags === 'number'
      ? !(flags & (fs.constants.O_RDWR | fs.constants.O_WRONLY)) : flags === 'r';
    events.push(directory ? 'directory' : readonly ? 'readonly' : 'file');
    if (directory || fault === 'file' || readonly)
      throw Object.assign(new Error('EPERM flushing ' + events.at(-1)), { code: 'EPERM' });
    fsyncSync(fd);
  };
  if (fault === 'windows-mode') {
    for (const method of ['lstatSync', 'fstatSync'] as const) {
      const original = fs[method];
      Object.assign(fs, { [method]: (...args: unknown[]) => {
        const stat = Reflect.apply(original, fs, args);
        if (stat) stat.mode |= stat.isDirectory() ? 0o777 : 0o666;
        return stat;
      } });
    }
  }
  try {
    if (mixedCase) process.env.ELANOUS_CONFIG_DIR = root;
    else delete process.env.ELANOUS_CONFIG_DIR;
    require('../../../elanous-config-dir.ts').setElanousConfigDir(root);
    const seat = require('../../../seat-dispatch/seat-request-ledger.ts') as typeof import('../../../seat-dispatch/seat-request-ledger.js');
    const shell = require('../../../shell-primitive/runshell-approval.ts') as typeof import('../../../shell-primitive/runshell-approval.js');
    const tui = require('../../../tui-client/next-runshell-approval.ts') as typeof import('../../../tui-client/next-runshell-approval.js');
    const app = require('../../../nexus/apps/app-build-run-authority.ts') as typeof import('../../../nexus/apps/app-build-run-authority.js');
    const relay = require('../../../relay/public-app-auto-registration.ts') as typeof import('../../../relay/public-app-auto-registration.js');
    if (!nativeWindows) Object.defineProperty(process, 'platform', { value: platform });
    const success = platform === 'win32' && fault !== 'file';
    const check = (write: () => void) => {
      if (success) write();
      else assert.throws(write, { code: 'EPERM' });
    };
    const verify = (rename = false) => {
      const expected = ['file'];
      if (rename && fault !== 'file') expected.push('rename');
      if (fault === 'directory') expected.push('directory');
      assert.deepEqual(events.splice(0), expected);
    };
    fs.writeFileSync(ledger, '{"key":"old"}\n');
    check(() => seat.appendSeatRequestRows(ledger, [{ key: 'new' }]));
    verify(true);
    assert.equal(fs.readFileSync(ledger, 'utf8'), fault === 'file'
      ? '{"key":"old"}\n' : '{"key":"old"}\n{"key":"new"}\n');
    assert.ok(!fs.readdirSync(root).some(name => name.endsWith('.tmp')));

    verified.push('seat-request');

    const issuer = tui.createRunShellApprovalIssuer();
    const executablePath = import.meta.path;
    const request = { argv: [executablePath], cwd: root, callerSeat: 'seat', sessionId: 'session',
      bytesSha256: createHash('sha256').update(fs.readFileSync(executablePath)).digest('hex') };
    const approval = issuer.issue(request);
    const consume = () => shell.consumeRunShellApproval({ ...request, approval, executablePath, publicKeyPem: issuer.publicKey });
    check(consume);
    verify();
    assert.equal(fs.readFileSync(join(root, 'runshell', 'consumed', approval.payload.nonce), 'utf8'), '');
    assert.throws(consume, { code: 'EEXIST' });

    verified.push('runshell-approval');

    const methods: string[] = [];
    const input = { deploymentId: 'dyn-' + randomUUID(), ownerId: 'owner-a', appSlug: 'synthetic-app',
      runId: 'run-a', sourceHead: 'a'.repeat(40), artifactDigest: 'b'.repeat(64), relayKeyId: 'key-a',
      approvalId: randomUUID(), expiresAt: '2030-01-01T01:00:00Z' };
    const grants = join(root, 'grants');
    const provider = app.createAppDeploymentGrantProvider({ root: grants, now: () => Date.parse('2030-01-01T00:00:00Z'),
      getSession: () => ({ nexusUrl: 'https://api.elanous.ai', appSlug: input.appSlug, sessionToken: 'aps_' + randomUUID() }),
      fetcher: (async (url, init) => {
        methods.push(init?.method ?? '');
        if (init?.method === 'DELETE') return Response.json({ revoked: true });
        const { ownerId, ...binding } = input;
        if (String(url).endsWith('/introspect'))
          return Response.json({ ...binding, memberId: ownerId, grantId: 'grant-a', grantVersion: 1 });
        return Response.json({ ...binding, memberId: ownerId, grantId: 'grant-a', grantVersion: 1,
          credential: 'dpg_' + 'x'.repeat(43) }, { status: 201 });
      }) as typeof fetch });
    if (success) assert.equal((await provider.issue(input)).grantId, 'grant-a');
    else await assert.rejects(provider.issue(input), /DEPLOYMENT_GRANT_REFUSED/);
    verify();
    assert.deepEqual(methods, success ? ['POST'] : ['POST', 'DELETE']);
    assert.equal(fs.existsSync(join(grants, 'grant-a.json')), success);

    if (success) {
      const { binding } = JSON.parse(fs.readFileSync(join(grants, 'grant-a.json'), 'utf8'));
      assert.equal(binding.grantId, 'grant-a');
      assert.equal(binding.runId, 'run-a');
      assert.equal((await provider.introspect('grant-a'))?.runId, 'run-a');
    }
    verified.push('deployment-grant');

    const file = join(process.env.ELANOUS_CONFIG_DIR ?? root, 'auto.json');
    const empty = '{"apps":[]}\n';
    // Seed failure cases so the fault reaches register(), not the constructor.
    if (!success) fs.writeFileSync(file, empty, { mode: 0o600 });
    const serverId = 'a'.repeat(64);
    const ownerId = 'owner-a';
    const registration = { serverId, ownerId, user: 'alice', app: 'booking',
      deploymentId: input.deploymentId, grantId: 'grant-a', expiresAt: input.expiresAt };
    let applied = false;
    const registrar = relay.createRelayAutoAppRegistrar({
      file, domain: 'elanous.app', now: () => Date.parse('2030-01-01T00:00:00Z'),
      staticPolicy: () => ({
        trustedHostKeys: new Map([[serverId, 'x'.repeat(43)]]),
        hostOwnerMemberIds: new Map([[serverId, ownerId]]),
        publicDispatchRoutes: new Map([['alice', { serverId, ownerMemberId: ownerId }]]),
        publicReadableApps: new Set(), publicVisitorWritePolicies: [],
      }),
      apply: policy => { applied = policy.publicReadableApps.has('alice/booking'); },
    });
    assert.deepEqual(events.splice(0), success ? ['file'] : []);
    assert.equal(fs.readFileSync(file, 'utf8'), empty);
    check(() => registrar.register(serverId, ownerId, registration));
    // Marker flush, then replacement flush and rename. POSIX retries sync during marker cleanup.
    assert.deepEqual(events, success ? ['file', 'file', 'relay-rename']
      : fault === 'directory' ? ['file', 'directory', 'directory'] : ['file']);
    assert.equal(applied, success);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')),
      success ? { apps: [registration], pins: [] } : { apps: [] });
    assert.equal(fs.existsSync(file + '.pending'), fault === 'file');
    verified.push('relay-registration');
    console.log(JSON.stringify(verified));
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
}

if (import.meta.main) await probe(process.argv[2] as NodeJS.Platform, process.argv[3]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DIR-FSYNC-REST',
  title: 'RunShell, deployment grant, seat journal and relay directory durability',
  async run(ctx) {
    const probes = process.platform === 'win32' ? [['win32', 'native']] : [
      ['win32', 'readonly+directory'], ['win32', 'windows-mode'], ['linux', 'directory'],
      ['linux', 'file'], ['win32', 'file'],
    ];
    probes.push(['win32', 'env-case']);
    const writers = ['seat-request', 'runshell-approval', 'deployment-grant', 'relay-registration'];
    for (const [platform, fault] of probes) {
      const child = spawnSync(process.execPath, [import.meta.path, platform, fault], { encoding: 'utf8' });
      const error = child.stderr.split('\n').find(line => /^(AssertionError|error|Error):/.test(line));
      assert.equal(child.status, 0, `${platform} ${fault}: ${error ?? child.error?.message ?? 'probe failed'}`);
      assert.deepEqual(JSON.parse(child.stdout), writers, `${platform} ${fault}: missing writer`);
    }
    for (const writer of writers) {
      ctx.recorder.event('writer.sync', { writer, probes });
    }
    return { ok: true };
  },
}];
