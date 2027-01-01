import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { readRelayMemberKeyFile } from '../../../relay/member-token-provider.js';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chmodSync, statSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAppBuildRunAuthority, loadAppBuildRunAuthorityKey } from '../../../nexus/apps/app-build-run-authority.js';
import { createDpapi, type Dpapi } from '../../../platform/dpapi.js';
import { openToOthers } from '../../../platform/private-mode.js';
import { winNativeCaps } from '../../../platform/win-native-caps.js';
import { readTuiMemberSession } from '../../../tui/member-session-contract.js';
import { writeSourceFileRaw } from '../../../graph-runner/app-build/source-file-json.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// Only the OS profile boundary is simulated. Each user can open only its own opaque handles.
function profile(): Dpapi {
  const handles = new Map<string, Uint8Array>();
  return {
    available: () => true,
    protect(bytes) {
      const handle = randomBytes(32);
      handles.set(handle.toString('hex'), bytes.slice());
      return handle;
    },
    unprotect(bytes) {
      const value = handles.get(Buffer.from(bytes).toString('hex'));
      if (!value) throw new Error('foreign profile');
      return value;
    },
  };
}

const filename = 'app-build-authority.key';
function fixture(base: string) {
  const root = realpathSync(mkdtempSync(join(base, 'issuer-')));
  const path = join(root, filename);
  const warnings: string[] = [];
  const user = process.platform === 'win32' ? createDpapi() : profile();
  const boot = (file = path, directory = root, dpapi = user) => loadAppBuildRunAuthorityKey(file, {
    root: directory, platform: 'win32', dpapi, warn: line => warnings.push(line),
  });
  return { root, path, warnings, boot };
}

function assertNoSecretOutput(label: string, output: Buffer, key: Buffer, envelope: Buffer) {
  for (const [name, secret] of [['key', key], ['envelope', envelope], ['DPAPI blob', envelope.subarray('NEXUS-DPAPI-v1'.length)]] as const) {
    for (const representation of [secret, Buffer.from(secret.toString('hex')), Buffer.from(secret.toString('base64'))]) {
      assert.ok(!output.includes(representation), `${label}: expected no ${name} bytes in stdout/stderr; observed ${name} disclosure`);
    }
  }
}

const session = { nexusUrl: 'https://api.elanous.ai', appSlug: 'sample', sessionToken: 'aps_fixture' };
const grant = { ownerId: 'member', userSlug: 'owner', runId: 'run-1', appSlug: 'sample',
  sourceHead: 'a'.repeat(40), issuerExpiresAt: '2099-01-01T00:00:00Z' };

// Keep every fixture off SimKit's deep universe path, including the sibling used for escape checks.
function withFixtures(run: (ctx: SimWorldScenarioContext, base: string) => void | SimWorldScenarioOutcome | Promise<void | SimWorldScenarioOutcome>): SimWorldScenario['run'] {
  return async ctx => {
    const base = mkdtempSync(join(tmpdir(), 'da-'));
    try {
      return await run(ctx, realpathSync(base)) ?? { ok: true };
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  };
}

function openRuns(root: string, ctx: SimWorldScenarioContext) {
  const runs = join(root, 'runs');
  mkdirSync(runs);
  chmodSync(runs, 0o777);
  const mode = statSync(runs).mode;
  ctx.recorder.event('issuer.runs', { mode });
  if (process.platform !== 'win32') assert.ok(openToOthers(mode, 'linux'));
  return runs;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-DYNAMIC-APP-PERMISSIONS',
    title: 'Reload a CurrentUser key, issue a build seal and resolve its owner after restart',
    run: withFixtures(async (ctx, base) => {
      const { root, path, warnings, boot } = fixture(base);
      const rows = winNativeCaps().filter(row => row.id === 'dynamic-app-permissions');
      assert.equal(rows.length, 1, `expected one dynamic-app-permissions ledger row; observed ${rows.length}`);
      ctx.recorder.event('issuer.fixture', { length: root.length });
      const write = fs.writeFileSync;
      let competingKey: string | undefined;
      let raced = false;
      let first: string | undefined;
      try {
        fs.writeFileSync = ((...args: Parameters<typeof fs.writeFileSync>) => {
          if (!raced && args[0] === path && typeof args[2] === 'object' && args[2]?.flag === 'wx') {
            raced = true;
            competingKey = boot();
            const error = new Error('concurrent key creator won') as NodeJS.ErrnoException;
            error.code = 'EEXIST';
            throw error;
          }
          return write(...args);
        }) as typeof fs.writeFileSync;
        syncBuiltinESMExports();
        first = boot();
      } finally {
        fs.writeFileSync = write;
        syncBuiltinESMExports();
      }
      assert.ok(raced && competingKey, 'expected the competing native boot to store a DPAPI key');
      assert.equal(first, competingKey, 'expected native boot to load the competing DPAPI key and issue permissions without WSL');
      assert.ok(first, 'expected a usable run authority key');
      const stored = readFileSync(path);
      assert.ok(stored.toString('ascii', 0, 'NEXUS-DPAPI-v1'.length) === 'NEXUS-DPAPI-v1');
      assert.ok(!stored.includes(Buffer.from(first, 'hex')));
      const runs = openRuns(root, ctx);
      const authority = () => {
        const hostKey = boot();
        assert.ok(!!hostKey && hostKey === first);
        return createAppBuildRunAuthority({ root: runs, hostKey, platform: 'win32',
          retainedSession: () => session, relayKeyFingerprint: () => 'b'.repeat(64) });
      };
      assert.doesNotThrow(() => authority().issue(grant, session), 'win32 privateRoot must issue run authority');
      const seal = join(runs, 'run-1.json');
      assert.ok(existsSync(seal));
      chmodSync(seal, 0o666);
      writeFileSync(seal + '.sessions', '', { flag: 'wx' });
      chmodSync(seal + '.sessions', 0o666);
      assert.deepEqual(authority().resolve('run-1', 'sample', grant.sourceHead), { memberId: 'member', userSlug: 'owner' });
      assert.deepEqual(warnings, []);
      // An ok ledger row is justified only after native issuance and reload work.
      assert.equal(rows[0]?.status, 'ok', `expected dynamic-app-permissions ledger status ok after issuance; observed ${rows[0]?.status}`);
      const daemonScript = fileURLToPath(new URL('./win-native-dynamic-app-permissions-daemon.ts', import.meta.url));
      const daemonKeyPath = join(root, 'nexus', filename);
      const daemonEnv = { ...process.env, ELANOUS_WINDOWS_LIMITED_REASONS: 'policy', WSL_DISTRO_NAME: undefined, ELANOUS_NEXUS_NO_AUTH: undefined };
      const startDaemon = () => {
        const child = spawn(process.execPath, [daemonScript, root], { env: daemonEnv, cwd: fileURLToPath(new URL('../../../../', import.meta.url)), stdio: ['pipe', 'pipe', 'pipe'] });
        const ready = new Promise<void>((resolve, reject) => {
          child.stderr.on('data', chunk => process.stderr.write(chunk));
          const lines = createInterface({ input: child.stdout });
          lines.on('line', line => { if (!line.includes('{"ready":true}')) return; lines.close(); resolve(); });
          child.once('error', reject);
          child.once('exit', code => { if (code !== null && code !== 0) reject(new Error(`native daemon exited ${code}`)); });
        });
        return { child, ready };
      };
      const firstDaemon = startDaemon();
      await firstDaemon.ready;
      assert.ok(existsSync(daemonKeyPath), `expected the booted native daemon to persist its authority envelope at ${daemonKeyPath}`);
      firstDaemon.child.stdin.write('restart\n'); firstDaemon.child.stdin.end();
      await new Promise<void>((resolve, reject) => firstDaemon.child.once('exit', code => code === 0 ? resolve() : reject(new Error(`native daemon restart exit ${code}`))));
      const restartedDaemon = startDaemon();
      await restartedDaemon.ready;
      assert.ok(existsSync(daemonKeyPath), 'expected the restarted native daemon to reload its authority envelope');
      restartedDaemon.child.stdin.write('stop\n'); restartedDaemon.child.stdin.end();
      await new Promise<void>((resolve, reject) => restartedDaemon.child.once('exit', code => code === 0 ? resolve() : reject(new Error(`native daemon stop exit ${code}`))));
      ctx.recorder.event('issuer.restart', { issued: true, resolved: true });
    }),
  },
  {
    id: 'WIN-NATIVE-DYNAMIC-APP-PERMISSIONS-EDGES',
    title: 'Reject foreign, redirected and substituted keys and migrate a legacy key once',
    run: withFixtures((ctx, base) => {
      const { root, path, boot, warnings } = fixture(base);
      // Exercise both production readers using real files on either side of the roots.
      const credentials = mkdtempSync(join(base, 'credentials-'));
      const outsideCredentials = mkdtempSync(join(base, 'foreign-'));
      const keyInside = join(credentials, 'member.key');
      const keyOutside = join(outsideCredentials, 'member.key');
      const sessionInside = join(credentials, 'member-session.json');
      const sessionOutside = join(outsideCredentials, 'member-session.json');
      const validSession = JSON.stringify({ nexusUrl: 'https://api.elanous.ai', sessionToken: 'aps_fixture', expiresAt: '2099-01-01T00:00:00Z' });
      for (const file of [keyInside, keyOutside]) writeFileSync(file, 'emk_fixture', { mode: 0o600 });
      for (const file of [sessionInside, sessionOutside]) writeFileSync(file, validSession, { mode: 0o600 });
      const roots = { platform: 'win32' as const, profile: credentials, configDir: credentials };
      assert.equal(readRelayMemberKeyFile(keyInside, roots), 'emk_fixture', 'expected inside relay key accepted; observed refusal');
      const noFollowRoots = { ...roots, constants: { O_RDONLY: fs.constants.O_RDONLY } };
      assert.equal(readRelayMemberKeyFile(keyInside, noFollowRoots), 'emk_fixture', 'no O_NOFOLLOW: expected ordinary relay key accepted; observed refusal');
      const relayLink = join(credentials, 'linked.key');
      symlinkSync(keyInside, relayLink, 'file');
      let linkOpens = 0;
      const relayOpen = fs.openSync;
      try {
        fs.openSync = ((...args: Parameters<typeof fs.openSync>) => { if (args[0] === relayLink) linkOpens++; return relayOpen(...args); }) as typeof fs.openSync;
        syncBuiltinESMExports();
        assert.throws(() => readRelayMemberKeyFile(relayLink, noFollowRoots), /relay member key unavailable/, 'no O_NOFOLLOW: expected linked relay key refused; observed acceptance');
        assert.equal(linkOpens, 0, `no O_NOFOLLOW: expected linked relay key rejected before opening; observed ${linkOpens} opens`);
      } finally { fs.openSync = relayOpen; syncBuiltinESMExports(); }
      const largeRelay = join(credentials, 'large.key');
      writeFileSync(largeRelay, 'emk_fixture' + ' '.repeat(4097 - 'emk_fixture'.length), { mode: 0o600 });
      let relayReads = 0;
      const relayRead = fs.readSync;
      try {
        fs.readSync = ((...args: Parameters<typeof fs.readSync>) => { relayReads++; return relayRead(...args); }) as typeof fs.readSync;
        syncBuiltinESMExports();
        assert.throws(() => readRelayMemberKeyFile(largeRelay, noFollowRoots), /relay member key unavailable/, 'no O_NOFOLLOW: expected oversized relay key refused; observed acceptance');
        assert.equal(relayReads, 0, `no O_NOFOLLOW: expected oversized relay key rejected before reading; observed ${relayReads} reads`);
      } finally { fs.readSync = relayRead; syncBuiltinESMExports(); }
      assert.equal(readTuiMemberSession(sessionInside, 0, roots)?.sessionToken, 'aps_fixture', 'expected inside session accepted; observed refusal');
      assert.throws(() => readRelayMemberKeyFile(keyOutside, roots), /relay member key unavailable/, 'expected outside relay key refused; observed acceptance');
      assert.equal(readTuiMemberSession(sessionOutside, 0, roots), undefined, 'expected outside session refused; observed acceptance');
      const configRoots = { ...roots, configDir: outsideCredentials };
      assert.equal(readRelayMemberKeyFile(keyOutside, configRoots), 'emk_fixture', 'expected configDir relay key accepted; observed refusal');
      assert.equal(readTuiMemberSession(sessionOutside, 0, configRoots)?.sessionToken, 'aps_fixture', 'expected configDir session accepted; observed refusal');
      // Model the Windows canonical names while keeping the actual file operations real.
      for (const [label, canonical, accepted] of [
        ['case-insensitive profile', 'c:\\users\\ALICE\\member', true],
        ['public', 'C:\\Users\\Public\\member', false],
        ['program data', 'C:\\ProgramData\\member', false],
        ['profile traversal', 'C:\\Users\\Alice\\..\\Public\\member', false],
      ] as const) {
        const mapped = { ...roots, realpath: (file: string) => file === credentials ? 'C:\\Users\\Alice' : canonical };
        if (accepted) {
          assert.equal(readRelayMemberKeyFile(keyInside, mapped), 'emk_fixture', `${label}: expected relay accepted; observed refusal`);
          assert.equal(readTuiMemberSession(sessionInside, 0, mapped)?.sessionToken, 'aps_fixture', `${label}: expected session accepted; observed refusal`);
        } else {
          assert.throws(() => readRelayMemberKeyFile(keyInside, mapped), /relay member key unavailable/, `${label}: expected relay refused; observed acceptance`);
          assert.equal(readTuiMemberSession(sessionInside, 0, mapped), undefined, `${label}: expected session refused; observed acceptance`);
        }
      }
      // A competing boot creates the actual path between the missing-file check and wx.
      for (const unsafeWinner of [false, true]) {
        const race = fixture(base);
        const originalWrite = fs.writeFileSync;
        let winner: string | undefined;
        let injected = false;
        try {
          fs.writeFileSync = ((file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => {
            if (file === race.path && !injected) {
              injected = true;
              winner = race.boot();
              assert.ok(winner, 'EEXIST: expected competing boot to create a key; observed refusal');
              if (unsafeWinner) linkSync(race.path, join(race.root, 'extra-link'));
              const error = new Error('concurrent creator') as NodeJS.ErrnoException;
              error.code = 'EEXIST';
              throw error;
            }
            return originalWrite(file, data, options);
          }) as typeof fs.writeFileSync;
          syncBuiltinESMExports();
          const result = race.boot();
          assert.ok(injected, 'EEXIST: expected creation race injection; observed no injection');
          if (unsafeWinner) {
            assert.equal(result, undefined, 'EEXIST: expected linked winner rejected after validation; observed key');
            assert.equal(race.warnings.at(-1), '[nexus] build run authority disabled: unsafe key file');
          } else {
            assert.equal(result, winner, 'EEXIST: expected winner key reread; observed different key or refusal');
            assert.deepEqual(race.warnings, []);
          }
        } finally { fs.writeFileSync = originalWrite; syncBuiltinESMExports(); }
      }
      const oversizedRoot = mkdtempSync(join(base, 'oversized-'));
      const oversizedPath = join(oversizedRoot, filename);
      writeFileSync(oversizedPath, Buffer.alloc(16 * 1024 + 1));
      let reads = 0;
      const originalRead = fs.readSync;
      try {
        fs.readSync = ((...args: Parameters<typeof fs.readSync>) => { reads++; return originalRead(...args); }) as typeof fs.readSync;
        syncBuiltinESMExports();
        assert.equal(boot(oversizedPath, oversizedRoot), undefined, 'expected oversized issuer envelope refused; observed key');
        assert.equal(reads, 0, `expected oversized issuer envelope rejected before reading; observed ${reads} reads`);
      } finally { fs.readSync = originalRead; syncBuiltinESMExports(); }
      assert.equal(warnings.pop(), '[nexus] build run authority disabled: unsafe key file', 'expected oversized file warning; observed different warning');
      const envelope = join(root, 'session.json');
      const envelopeData = JSON.stringify({ nexusUrl: 'http://127.0.0.1', sessionToken: 'aps_fixture',
        expiresAt: '2099-01-01T00:00:00Z' });
      writeFileSync(envelope, envelopeData, { mode: 0o600 });
      writeFileSync(envelope + '.next', envelopeData, { mode: 0o600 });
      let swapped = false;
      const replaced = readTuiMemberSession(envelope, 0, { platform: 'win32', profile: root, configDir: root,
        realpath(file) {
          const canonical = realpathSync(file);
          if (file === envelope && !swapped) { renameSync(envelope + '.next', envelope); swapped = true; }
          return canonical;
        } });
      assert.ok(swapped, 'the session file was replaced after its initial check');
      if (replaced !== undefined) return { ok: false, diff: 'expected: replaced session rejected\nobserved: replaced session accepted' };
      rmSync(envelope);
      if (process.platform !== 'win32') {
        const rawRoot = join(root, 'raw');
        mkdirSync(rawRoot, { mode: 0o700 });
        const rawAlias = join(root, 'raw-alias');
        symlinkSync(rawRoot, rawAlias, 'dir');
        let rawPath = '';
        try { rawPath = writeSourceFileRaw(rawAlias, 'run', 'fixture', 'linux').path; }
        catch { return { ok: false, diff: 'expected: POSIX symlink root accepted\nobserved: POSIX symlink root rejected' }; }
        assert.equal(readFileSync(rawPath, 'utf8'), 'fixture');
        assert.throws(() => writeSourceFileRaw(rawAlias, 'run', 'fixture', 'win32'), /BUILD_MODEL_RAW_INVALID/);
        rmSync(rawAlias);
        rmSync(rawRoot, { recursive: true });
      }
      ctx.recorder.event('issuer.fixture', { length: root.length });
      if (process.platform !== 'win32') {
        const keyDir = mkdtempSync(join(base, 'posix-key-'));
        const keyPath = join(keyDir, filename);
        const key = randomBytes(32);
        writeFileSync(keyPath, key, { mode: 0o600 });
        assert.equal(loadAppBuildRunAuthorityKey(keyPath, { root: keyDir, platform: 'linux' }), key.toString('hex'),
          'expected private POSIX key accepted; observed refusal or different key');
        chmodSync(keyPath, 0o644);
        assert.throws(() => loadAppBuildRunAuthorityKey(keyPath, { root: keyDir, platform: 'linux' }),
          /BUILD_RUN_AUTHORITY_REFUSED/, 'expected exposed POSIX key refused; observed acceptance');
      }
      const runs = openRuns(mkdtempSync(join(base, 'posix-')), ctx);
      ctx.recorder.event('issuer.fixture', { length: dirname(runs).length });
      const posix = createAppBuildRunAuthority({ root: runs, hostKey: randomBytes(32).toString('hex'), platform: 'linux',
        retainedSession: () => session, relayKeyFingerprint: () => 'b'.repeat(64) });
      const exposed = openToOthers(statSync(runs).mode, 'linux');
      if (exposed) assert.throws(() => posix.issue(grant, session), /BUILD_RUN_AUTHORITY_REFUSED/);
      else posix.issue(grant, session);
      assert.equal(existsSync(join(runs, 'run-1.json')), !exposed);
      // Isolate real stdout/stderr, including native writes, from the simulation runner.
      const child = spawnSync(process.execPath, [fileURLToPath(new URL('./win-native-dynamic-app-permissions-output.ts', import.meta.url)), base], { encoding: 'buffer' });
      assert.equal(child.status, 0, `output cases: expected child exit 0; observed ${child.status} (${child.error?.message ?? child.signal ?? 'exit'})`);
      const outputKey = readFileSync(join(base, 'output-key'));
      const outputEnvelope = readFileSync(join(base, 'output-envelope'));
      assertNoSecretOutput('edge cases stdout', child.stdout, outputKey, outputEnvelope);
      assertNoSecretOutput('edge cases stderr', child.stderr, outputKey, outputEnvelope);
      const legacy = randomBytes(32);
      writeFileSync(path, legacy);
      assert.ok(boot() === legacy.toString('hex'));
      assert.equal(warnings.shift(), '[nexus] migrated plaintext build run authority key to DPAPI for current-user protection');
      const stored = readFileSync(path);
      assert.ok(!stored.includes(legacy));
      assert.deepEqual(readdirSync(root), [filename]);
      assert.ok(boot() === legacy.toString('hex') && stored.equals(readFileSync(path)));
      assert.ok(boot(path, root, profile()) === undefined);
      assert.ok(stored.equals(readFileSync(path)));
      const other = mkdtempSync(join(base, 'outside-'));
      ctx.recorder.event('issuer.fixture', { length: other.length });
      const copied = join(other, filename);
      assert.ok(boot(copied) === undefined && !existsSync(copied));
      copyFileSync(path, copied);
      assert.ok(boot(copied, other) === undefined);
      const alias = join(root, 'alias');
      symlinkSync(other, alias, 'junction');
      assert.ok(boot(join(alias, filename), alias) === undefined);
      const linked = join(root, 'linked');
      mkdirSync(linked);
      const file = join(linked, filename);
      symlinkSync(path, file, 'file');
      assert.ok(boot(file, linked) === undefined);
      linkSync(path, join(root, 'duplicate'));
      assert.ok(boot() === undefined);
      assert.ok(warnings.length === 6 && warnings.every(line =>
        /^\[nexus\] build run authority disabled: (DPAPI user or key binding failed|unsafe key path|unsafe key file)$/.test(line)));
      ctx.recorder.event('issuer.refused', { refused: warnings.length, migrated: true });
    }),
  },
];
