import { expect, test } from 'bun:test';

// The cloud user-data and the tmpfs lease store run on the Linux spot image only (/dev/shm, GNU tools);
// a macOS gate host cannot execute them, so it skips these two and a Linux host proves them.
const linuxOnly = test.skipIf(process.platform !== 'linux');
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bootstrapPolicy, spotUserData, validateLeases, type BootstrapRelay, type RuntimeLease } from '../../../kit/compute-grant/spot-bootstrap.js';
import { activateSpotLeases, spotRuntimeReady } from '../../../kit/compute-grant/spot-bootstrap-runtime.js';
import { createSpotHeal } from '../../../kit/compute-grant/spot-heal.js';
import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';

const base = 'https://relay.invalid';
linuxOnly('cloud user-data executes only the signed installer; tamper powers off without installation', () => {
  const root = mkdtempSync(join(tmpdir(), 'turnkey-'));
  try {
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const p = { ...bootstrapPolicy(), publicKey: String(keys.publicKey.export({ type: 'spki', format: 'pem' })) };
    const installer = readFileSync('scripts/res/spot-bootstrap-install.sh', 'utf8');
    writeFileSync(join(root, 'bundle'), installer);
    writeFileSync(join(root, 'signature'), sign('sha256', Buffer.from(installer), keys.privateKey));
    const executable = (name: string, text: string) => writeFileSync(join(root, name), '#!/bin/bash\nset -eu\n' + text, { mode: 0o700 });
    executable('curl', 'case "$*" in *bootstrap-signature*) file=signature;; *) file=bundle;; esac\nwhile [ "$1" != -o ]; do shift; done\ncp "$SIM_ROOT/$file" "$2"\n');
    executable('runuser', 'while [ \"$1\" != -- ]; do shift; done; shift; exec \"$@\"\n');
    executable('eln', 'test -f "$SIM_ROOT/installed"\nprintf "%s" "$*" > "$SIM_ROOT/entry"\n');
    executable('python3', 'if [ "$1" = -c ]; then tee "$SIM_ROOT/pins" | /usr/bin/python3 "$@"; else cat >/dev/null; echo report >> "$SIM_ROOT/notices"; fi\n');
    executable('apt-get', 'printf "apt %s\\n" "$*" >> "$SIM_ROOT/packages"\n');
    executable('id', 'exit 0\n');
    executable('getent', 'printf "spot:x:1:1::%s:/bin/bash\\n" "$SIM_ROOT"\n');
    executable('unzip', 'exit 0\n');
    executable('install', 'echo bun >> "$SIM_ROOT/packages"\n');
    executable('bun', 'printf "%s" "$*" > "$SIM_ROOT/runtime-pins"\n');
    executable('ln', 'touch "$SIM_ROOT/installed"\n');
    executable('systemctl', 'echo retired >> "$SIM_ROOT/retired"\n');
    const boot = spotUserData(base, p);
    expect(boot).not.toMatch(/tailscale|authorized_keys|ssh /);
    const launch = () => spawnSync('bash', [], { input: boot, encoding: 'utf8',
      env: { ...process.env, HOME: root, SIM_ROOT: root, PATH: root + ':' + process.env.PATH, TMPDIR: root } });
    expect(launch().status).toBe(0);
    expect(readFileSync(join(root, 'packages'), 'utf8')).toContain('apt install -y -qq ca-certificates=20261130ubuntu0.24.04.1 curl=8.5.0-2ubuntu10.17 unzip=6.0-28ubuntu4.1 git=1:2.43.0-1ubuntu7.5 nodejs=18.19.1+dfsg-6ubuntu5 npm=9.2.0~ds1-2 gh=2.45.0-1ubuntu0.3');
    expect(JSON.parse(readFileSync(join(root, 'pins'), 'utf8')).pins).toEqual(p.pins);
    expect(readFileSync(join(root, 'runtime-pins'), 'utf8')).toContain(p.install.codex_package + '@' + p.pins.codex);
    expect(readFileSync(join(root, 'runtime-pins'), 'utf8')).toContain(p.install.eln_package + '@' + p.pins.eln);
    expect(readFileSync(join(root, 'entry'), 'utf8')).toContain('--turnkey --ready-deadline');
    rmSync(join(root, 'installed'));
    rmSync(join(root, 'retired'));
    writeFileSync(join(root, 'bundle'), installer + '\necho tampered\n');
    const refused = launch();
    expect(refused.status).not.toBe(0);
    expect(() => readFileSync(join(root, 'installed'))).toThrow();
    expect(readFileSync(join(root, 'notices'), 'utf8')).toBe('report\n');
    expect(readFileSync(join(root, 'retired'), 'utf8')).toBe('retired\n');
    expect(refused.stdout + refused.stderr).not.toContain('tampered');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const scenario of ['ready', 'denied', 'unready', 'late']) test(`real outbound worker + relay: ${scenario}`, async () => {
  const denied = scenario === 'denied';
  const store = new GrantStore(':memory:');
  const policy = loadGrantPolicy(), now = Date.now(), instanceId = 'i-12345678';
  const token = 'est_' + 'a'.repeat(64), events: string[] = [];
  const region = Object.keys(policy.spot!.certificates)[0]!;
  expectSpot(store.db, policy.spot!, { instanceId, region, accountId: '111111111111', pool: 'sim', roles: ['test'] }, now);
  const document = JSON.stringify({ instanceId });
  store.db.run('UPDATE expected_cells SET token_sha256=?, document=?, expires=? WHERE instance=?',
    [sha256(token), sha256(document), now + 60000, instanceId]);
  const adapter: BootstrapRelay = {
    bundle: async () => ({ bytes: new Uint8Array(), signature: new Uint8Array() }),
    leases: async (_, until) => {
      events.push('leases');
      if (denied) throw Error('private-provider-error');
      return [{ scope: 'github-read', token: 'private-access', expires: until }];
    },
    nexus: async (_, port, kind) => { expect(port).toBe(bootstrapPolicy().nexusPort); events.push(kind); },
    retireOnce: async (_, step) => { events.push('retire:' + step); },
  };
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
    peer: () => 'sim', record: row => { expect(JSON.stringify(row)).not.toContain('private-access'); }, bootstrap: adapter });
  const send = async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.startsWith('/latest/')) return new Response(path.endsWith('/document') ? document : 'synthetic-identity');
    // Cloud signature verification is covered by spot-gateway fixtures. Only the cloud identity boundary is synthetic here.
    if (path.endsWith('/hello')) return Response.json({ token, expires: now + 60000, heartbeatMs: 1 });
    if (path.endsWith('/lease')) { events.push('pull'); return new Response(null, { status: 401 }); }
    if (path.endsWith('/heartbeat') && events.includes('heartbeat')) return new Response(null, { status: 401 });
    return relay.handle(new Request(url, init));
  };
  try {
    await expect(runSpotHeartbeat(base, base + '/v1/spot/nonce', send, { turnkey: true, runtime: {
      activate: () => { events.push('activate'); return () => { events.push('cleanup'); }; },
      ready: () => { events.push('ready'); if (scenario === 'unready') throw Error('private-probe-error'); },
    }, ...(scenario === 'late' ? { readyDeadline: now - 1 } : {}),
      // SPOT-SELF-HEAL-LOCAL: a measured healthy cell, not this test machine's disk.
      heal: createSpotHeal({ root: mkdtempSync(join(tmpdir(), 'turnkey-heal-')), home: tmpdir(), used: () => 0, runtime: () => true }) })).rejects.toThrow(
      scenario === 'ready' ? 'Spot authorization refused' : 'Spot bootstrap refused: ' + (denied ? 'leases' : scenario === 'late' ? 'deadline' : 'readiness'));
    if (denied) expect(events).toEqual(['leases', 'retire:leases']);
    else if (scenario !== 'ready') expect(events).toEqual(['leases', 'activate', 'ready', 'cleanup', 'retire:' + (scenario === 'late' ? 'deadline' : 'readiness')]);
    else expect(events).toEqual(['leases', 'activate', 'ready', 'heartbeat', 'pull', 'cleanup', 'retire:deadline']);
    expect(Date.now() - now).toBeLessThan(bootstrapPolicy().readyMs);
    adapter.nexus = async () => { throw Error('Nexus unavailable'); };
    const missed = await relay.handle(new Request(base + '/v1/spot/heartbeat', { method: 'POST',
      headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ instanceId, documentHash: sha256(document) }) }));
    expect(missed.status).toBe(503);
    expect(store.db.query('SELECT heartbeat FROM expected_cells').get()).toEqual({ heartbeat: null });
    const unauthorized = await relay.handle(new Request(base + '/v1/spot/credentials', { method: 'POST', body: '{}' }));
    expect(unauthorized.status).toBe(401);
  } finally { store.close(); }
});

linuxOnly('access-only leases use memory and are erased; expired or overlong leases cannot activate', () => {
  const expires = Date.now() + 60000, previous = process.env.CODEX_HOME;
  const leases = (['github-read'] as const).map(scope => ({ scope, token: 'synthetic-access', expires }));
  const close = activateSpotLeases(leases, expires);
  const home = process.env.CODEX_HOME!;
  try {
    expect(home).toStartWith('/dev/shm/spot-');
    expect(() => readFileSync(home + '/auth.json', 'utf8')).toThrow();
  } finally { close(); }
  expect(() => readFileSync(home + '/auth.json')).toThrow();
  expect(process.env.CODEX_HOME).toBe(previous);
  expect(() => activateSpotLeases(leases, expires - 1)).toThrow('Scoped leases refused');
  expect(() => activateSpotLeases(leases.map(l => ({ ...l, expires: 0 })), expires)).toThrow('Scoped leases refused');
});

test('spot leases fail closed for extra, unknown, empty and expired credentials', () => {
  const now = Date.now(), until = now + bootstrapPolicy().leaseMs;
  const allowed: RuntimeLease = { scope: 'github-read', token: 'synthetic', expires: until };
  expect(validateLeases([allowed], now, until)).toEqual([allowed]);
  for (const leases of [[], [allowed, allowed], [{ ...allowed, scope: 'codex-mirror' as const }],
    [{ ...allowed, scope: 'unknown' as RuntimeLease['scope'] }], [{ ...allowed, token: '' }],
    [{ ...allowed, expires: now }], [{ ...allowed, expires: until + 1 }]])
    expect(() => validateLeases(leases, now, until)).toThrow('Scoped leases refused');
});

test('runtime readiness fails closed on command errors and empty version output', () => {
  const pins = bootstrapPolicy().pins;
  const run = (bad: string, empty = false) => (cmd: string, args: string[]) => ({
    status: cmd === bad && !empty ? null : 0,
    stdout: args.includes('--version') && cmd !== bad ? pins[cmd as keyof typeof pins] ?? '' : '',
  });
  for (const cmd of ['eln', 'bun', 'codex', 'gh']) expect(() => spotRuntimeReady(run(cmd))).toThrow();
  expect(() => spotRuntimeReady(run('codex', true))).toThrow('Runtime pin mismatch');
});
