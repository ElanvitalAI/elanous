import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldScenarios as original } from './GOAL-FAIL-STRUCT-DAF93C46E88D026D40FA-173-PROOF.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR } from '../../../secret/codex-cli-mirror.js';
import { brainProbe, liveApply } from '../../../kit/host-readiness/normalize.js';
import { liveWriteRows, sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import { secretLeaseStorePath } from '../../../secret/lease-store.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const WATCH_LINE = 'WATCH: native Codex login present on worker. Verify lease before removing hand copy.';
const HOST = 'fixture-worker';

function host(): HostFact {
  return { host: HOST, state: 'active', roles: ['hand'], tags: ['role:hand', 'billing:fixed'], hq: false,
    paid: true, paidApproved: true, health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' };
}

function setupFakeCodex(bin: string): void {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\n[ -r "${CODEX_HOME:-$HOME/.codex}/auth.json" ] || exit 8\n[ "$1" = login ] && [ "$2" = status ]\n', { mode: 0o700 });
}

function setupWorker(home: string, expiresAt: number): void {
  const dir = join(home, CODEX_LEASE_REMOTE_DIR);
  const codexHome = join(dir, 'codex-default');
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const access = 'synthetic-access-only';
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access } }), { mode: 0o600 });
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ providers: {
    'openai-codex': { source: 'mirror', codexHome, tokens: { accessToken: access, expiresAt },
      lease: { kind: 'oauth', provider: 'codex', owner: 'hq', leaseId: 'lease-1', issuedAt: expiresAt - 60_000, expiresAt } },
  } }), { mode: 0o600 });
  writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'hand-copy' } }), { mode: 0o600 });
  // A shell on this worker has explicitly selected the leased mirror. The native hand copy is unused.
  writeFileSync(join(home, 'codex-home'), codexHome);
}

function plainEnv(home: string, bin: string): NodeJS.ProcessEnv {
  return { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: readFileSync(join(home, 'codex-home'), 'utf8') };
}

function sshFor(home: string, bin: string, fact: HostFact): SshPort {
  return async (_host, script, timeoutMs) => {
    const startMs = Date.now();
    const isProbe = script.includes(brainLoginProbe);
    const toRun = isProbe ? [
      'echo os=Linux', 'echo tailnet=ok', `echo tailnet_name=${HOST}`, 'echo bun=1.4.2', 'echo node=v25.0.0',
      'echo "git=git version 2.40.0"', 'echo repo=/tmp/repo', 'echo modules=/tmp/repo', 'echo native=ok',
      'echo pty_spawn=ok', 'echo disk_percent=10', 'echo disk_free_kb=104857600', 'echo root_free_kb=314572800', 'echo mem_total_kb=16777216',
      `echo epoch=${Math.floor(startMs / 1000)}`, brainLoginProbe, brainProbe(fact),
    ].join('\n') : script;
    const result = spawnSync('sh', ['-c', toRun], { env: plainEnv(home, bin), timeout: timeoutMs, encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', startMs, endMs: Date.now() };
  };
}

async function caseRun(repairEnabled: boolean, seed: number, invalidLedger = false): Promise<{ root: string; result: Awaited<ReturnType<typeof sweepReadiness>>; repeated?: Awaited<ReturnType<typeof sweepReadiness>>; calls: number }> {
  const root = mkdtempSync(join(tmpdir(), `promise-kept-daf-${seed}-`));
  const now = Date.parse('2026-12-27T06:00:00Z') + seed * 1_000;
  const home = join(root, 'worker');
  const bin = join(root, 'bin');
  setupFakeCodex(bin);
  setupWorker(home, Date.now() + 3_600_000);
  writeFileSync(secretLeaseStorePath(root), JSON.stringify({ version: 1, leases: [{
    leaseId: 'lease-1', kind: 'oauth', provider: 'codex', account: 'default', owner: 'hq',
    target: { kind: 'host', host: HOST, remoteDir: CODEX_LEASE_REMOTE_DIR }, issuedAt: Date.now() - 1_000, expiresAt: Date.now() + 3_600_000,
  }] }));
  if (invalidLedger) writeFileSync(secretLeaseStorePath(root), '{invalid');
  const policy = loadReadinessPolicy();
  let calls = 0;
  const ssh = sshFor(home, bin, host());
  const result = await sweepReadiness({
    inboxRoot: root, policy, done: null, now: () => new Date(now), hosts: [host()], ssh,
    apply: repairEnabled ? liveApply(policy, ssh, root, root) : async () => false,
    authDoor: async () => { calls++; return { result: 'failed' }; },
    writeRows: rows => liveWriteRows(rows, join(root, 'readiness.db'), new Date(now)),
  });
  const repeated = repairEnabled ? await sweepReadiness({
    inboxRoot: root, policy, done: null, now: () => new Date(now), hosts: [host()], ssh,
    apply: liveApply(policy, ssh, root, root),
    authDoor: async () => { calls++; return { result: 'failed' }; },
    writeRows: rows => liveWriteRows(rows, join(root, 'readiness.db'), new Date(now)),
  }) : undefined;
  return { root, result, repeated, calls };
}

export async function invalidLeaseLedgerObservation() {
  const run = await caseRun(true, 1, true);
  try {
    return {
      copyPresent: existsSync(join(run.root, 'worker', '.codex', 'auth.json')),
      watch: run.result.results[0]?.brainCopyWatch,
      actions: run.result.results[0]?.actions,
      repeatWatch: run.repeated?.results[0]?.brainCopyWatch,
      openCount: failures(run.root).filter(row => row.ref === HOST && row.line === WATCH_LINE && row.closed === undefined).length,
    };
  } finally { rmSync(run.root, { recursive: true, force: true }); }
}

export function requireDisabledWatch(watch: boolean | undefined, openCount: number): void {
  if (watch !== true || openCount !== 1) {
    throw new Error(`expected WATCH failure with repair disabled, observed brainCopyWatch=${String(watch)}, open=${openCount}`);
  }
}

/** Negative control: removing the shipped lease-aware repair makes the injected failure observable as RED. */
export async function disabledRepairOutcome(seed: number): Promise<SimWorldScenarioOutcome> {
  const run = await caseRun(false, seed);
  try {
    const observed = run.result.results[0];
    const open = failures(run.root).filter(row => row.ref === HOST && row.line === WATCH_LINE && row.closed === undefined);
    requireDisabledWatch(observed?.brainCopyWatch, open.length);
    return simWorldFailure(`expected no WATCH after lease-aware repair, observed ${open[0]!.line}`,
      'the product repair line was disabled for the negative control');
  } finally { rmSync(run.root, { recursive: true, force: true }); }
}

async function prRun(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const run = await caseRun(true, seed);
  try {
    const observed = run.result.results[0];
    assert.equal(run.calls, 0, 'a leased remote Codex mirror must not open a native device login');
    assert.equal(existsSync(join(run.root, 'worker', '.codex', 'auth.json')), false,
      `the lease-aware repair must remove the unused native hand copy; observed=${JSON.stringify(observed)}`);
    assert.equal(observed?.brainCopyWatch, undefined,
      `expected native Codex WATCH to be cleared, observed ${String(observed?.brainCopyWatch)}`);
    assert.ok(observed?.actions?.includes('brain-copy-cleanup:applied'),
      `expected cleanup through the shipped sweep entry, observed ${JSON.stringify(observed?.actions)}`);
    assert.equal(failures(run.root).filter(row => row.line === WATCH_LINE && row.closed === undefined).length, 0,
      'the repeated WATCH failure must not recur after repair');
    assert.equal(run.repeated?.results.length, 1, 'the repeated sweep must produce a host result');
    assert.notEqual(run.repeated?.results[0]?.outcome, 'unreachable', 'a lost second probe is not a successful repeat');
    assert.equal(run.repeated?.results[0]?.brainCopyWatch, undefined, 'the WATCH must remain cleared');
    assert.equal(run.repeated?.results[0]?.actions?.includes('brain-copy-cleanup:applied') ?? false, false,
      'the second sweep must not apply cleanup twice');
    const red = await disabledRepairOutcome(seed);
    assert.equal(red.ok, false, `expected repair-disabled negative control to be RED, observed ${JSON.stringify(red)}`);
    ctx.recorder.event('promise-kept-daf93c46e88d026d40fa-173', {
      seed, enabled: { actions: observed?.actions ?? [], brainCopyWatch: observed?.brainCopyWatch ?? null },
      disabled: red,
    });
    return { ok: true };
  } finally { rmSync(run.root, { recursive: true, force: true }); }
}


function mainScene() {
const WATCH_LINE = 'WATCH: native Codex login present on worker. Verify lease before removing hand copy.';

function setupFakeCodex(binDir: string): void {
  mkdirSync(binDir, { recursive: true });
  // A separate worker has its own process table and login shell, not the test host's profile.
  writeFileSync(join(binDir, 'ps'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(join(binDir, 'worker-shell'), '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o700 });
  writeFileSync(join(binDir, 'codex'), `#!/bin/sh
# Like the real one: without CODEX_HOME it reads ~/.codex.
[ -r "\${CODEX_HOME:-$HOME/.codex}/auth.json" ] || exit 8
case "$1" in
  login) [ "$2" = status ] ;;
  *) exit 7 ;;
esac
`, { mode: 0o700 });
  writeFileSync(join(binDir, 'gh'), `#!/bin/sh
exit 0
`, { mode: 0o700 });
}

function setupWorkerMirror(home: string, expiresAt: number, revokedAt?: number): void {
  const dir = join(home, CODEX_LEASE_REMOTE_DIR);
  const codexHome = join(dir, 'codex-default');
  const access = 'synthetic-access-only';
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access, refreshToken: '', refresh_token: '' } }), { mode: 0o600 });
  const lease = { kind: 'oauth', provider: 'codex', owner: 'hq', leaseId: 'lease-1', issuedAt: expiresAt - 60_000, expiresAt, ...(revokedAt !== undefined ? { revokedAt } : {}) };
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({
    providers: { 'openai-codex': { source: 'mirror', codexHome, tokens: { accessToken: access, expiresAt, refreshToken: '' }, lease } },
  }), { mode: 0o600 });
}

function hostFact(host: string): HostFact {
  return {
    host, roles: ['hand'], tags: ['role:hand', 'billing:fixed'], hq: false, paid: false, paidApproved: false,
    health: 'healthy', state: 'active', priority: 1, ncpu: null, note: null, source: 'ledger',
  };
}

/** The environment a plain command gets on that server: CODEX_HOME only where the server itself sets it. */
function plainEnv(home: string, binDir: string): NodeJS.ProcessEnv {
  const { CODEX_HOME: _home, ELANOUS_CODEX_ACCOUNT: _account, ...env } = process.env;
  const set = join(home, 'plain-codex-home');
  return { ...env, HOME: home, SHELL: join(binDir, 'worker-shell'), PATH: `${binDir}:${process.env.PATH}`,
    ...(existsSync(set) && { CODEX_HOME: readFileSync(set, 'utf8') }) };
}
const plainLogin = (home: string, binDir: string) => spawnSync('sh', ['-c', 'codex login status'], { env: plainEnv(home, binDir) }).status;

function sshForHomes(homes: ReadonlyMap<string, string>, binDir: string): SshPort {
  return async (host, script, timeoutMs) => {
    const home = homes.get(host);
    if (!home) return { status: 255, stdout: '', stderr: 'unknown host', startMs: Date.now(), endMs: Date.now() };
    const startMs = Date.now();
    const isProbe = script.includes(brainLoginProbe);
    const toRun = isProbe
      ? [
          'echo "tailnet=ok"',
          `echo "tailnet_name=${host}"`,
          'echo "bun=1.4.2"',
          'echo "node=v25.0.0"',
          'echo "git=git version 2.40.0"',
          'echo "repo=/tmp/repo"',
          `echo "head_epoch=${Math.floor(startMs / 1000)}"`,
          'echo "modules=/tmp/repo"',
          'echo "native=ok"',
          'echo "pty_spawn=ok"',
          'echo "disk_percent=10"',
          'echo "disk_free_kb=104857600"', 'echo "root_free_kb=314572800"',
          'echo "mem_total_kb=16777216"',
          `echo "epoch=${Math.floor(startMs / 1000)}"`,
          brainLoginProbe,
          brainProbe(hostFact(host)),
        ].join('\n')
      : script;
    const r = spawnSync('sh', ['-c', toRun], {
      env: plainEnv(home, binDir),
      timeout: timeoutMs,
      encoding: 'utf8',
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', startMs, endMs: Date.now() };
  };
}

async function mainRun(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const previous = await original[0]!.run(ctx);
  if (!previous.ok) return previous;
  const root = mkdtempSync(join(tmpdir(), 'promise-173-'));
  try {
  const now = Date.now();
  const expiresAt = now + 3_600_000;
  const binDir = join(root, 'bin');
  setupFakeCodex(binDir);

  const homeValid = join(root, 'workers', 'worker-valid');
  const homeRevoked = join(root, 'workers', 'worker-revoked');
  mkdirSync(join(homeValid, '.codex'), { recursive: true });
  mkdirSync(join(homeRevoked, '.codex'), { recursive: true });
  // The same verified mirror, but this server's plain `codex` still reads ~/.codex (review of 2a9fb5733c4a).
  const homePlain = join(root, 'workers', 'worker-plain');
  // A laptop in the ledger with the very same state as worker-valid, but it only runs checks: HQ gives it no login.
  const homeLaptop = join(root, 'workers', 'laptop');
  mkdirSync(join(homeLaptop, '.codex'), { recursive: true });
  setupWorkerMirror(homeLaptop, expiresAt);
  writeFileSync(join(homeLaptop, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'hand-copy-4' } }));
  mkdirSync(join(homePlain, '.codex'), { recursive: true });
  setupWorkerMirror(homePlain, expiresAt);
  writeFileSync(join(homePlain, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'hand-copy-3' } }));
  setupWorkerMirror(homeValid, expiresAt);
  setupWorkerMirror(homeRevoked, expiresAt);
  writeFileSync(join(homeValid, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'hand-copy-1' } }));
  writeFileSync(join(homeRevoked, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'hand-copy-2' } }));

  for (const home of [homeValid, homeRevoked, homeLaptop]) writeFileSync(join(home, 'plain-codex-home'), join(home, CODEX_LEASE_REMOTE_DIR, 'codex-default'));

  // HQ lease ledger: worker-valid has an active lease; worker-revoked has a revoked lease.
  writeFileSync(secretLeaseStorePath(root), JSON.stringify({
    version: 1,
    leases: [
      { leaseId: 'lease-valid', kind: 'oauth', provider: 'codex', account: 'default', target: { kind: 'host', host: 'worker-valid', remoteDir: CODEX_LEASE_REMOTE_DIR }, owner: 'hq', issuedAt: now - 10_000, expiresAt },
      { leaseId: 'lease-revoked', kind: 'oauth', provider: 'codex', account: 'default', target: { kind: 'host', host: 'worker-revoked', remoteDir: CODEX_LEASE_REMOTE_DIR }, owner: 'hq', issuedAt: now - 10_000, expiresAt, revokedAt: now - 1_000 },
    ],
  }));

  // Seed a pre-existing open WATCH incident on worker-valid to prove closure once hand copy is removed.
  const openWatchId = recordFailure(WATCH_LINE, { kind: 'host', ref: 'worker-valid', by: 'WATCH', handoff: 'resource-lease' }, root, now - 5_000);

  const policy = loadReadinessPolicy();
  const homes = new Map([['worker-valid', homeValid], ['worker-revoked', homeRevoked], ['worker-plain', homePlain], ['laptop', homeLaptop]]);
  const ssh = sshForHomes(homes, binDir);
  const ledgerPath = resourceLedgerPath(root);

  const runSweep = (atMs: number) => sweepReadiness({
    inboxRoot: root,
    policy,
    done: null,
    tipEpoch: Math.floor(atMs / 1000),
    now: () => new Date(atMs),
    hosts: [hostFact('worker-valid'), hostFact('worker-revoked'), hostFact('worker-plain'), { ...hostFact('laptop'), roles: ['gate'], tags: ['role:gate'] }],
    ssh,
    apply: liveApply(policy, ssh, root, root),
    writeRows: rows => liveWriteRows(rows, ledgerPath, new Date(atMs)),
  });

  const first = await runSweep(now);
  const valid1 = first.results.find(r => r.host === 'worker-valid')!;
  const revoked1 = first.results.find(r => r.host === 'worker-revoked')!;

  assert.equal(existsSync(join(homeValid, '.codex', 'auth.json')), false, 'valid lease must remove hand copy');
  assert.equal(valid1.brainCopyWatch, undefined, 'brainCopyWatch must clear after hand copy removal');
  assert.equal(valid1.actions?.includes('brain-copy-cleanup:applied'), true, 'cleanup action must be recorded');
  assert.equal(valid1.actions?.includes('verification:failed'), false, 'verification must succeed');
  assert.equal(failures(root).find(r => r.id === openWatchId)?.closed !== undefined, true, 'pre-existing WATCH row must close');

  assert.equal(existsSync(join(homeRevoked, '.codex', 'auth.json')), true, 'revoked lease must keep hand copy');
  assert.equal(revoked1.brainCopyWatch, true, 'revoked lease must still warn');

  // After the cleanup a plain call with no CODEX_HOME of its own must still sign in, on every server.
  for (const [host, home] of homes) assert.equal(plainLogin(home, binDir), 0, `a plain codex call must sign in on ${host} after the sweep`);
  const plain1 = first.results.find(r => r.host === 'worker-plain')!;
  assert.equal(existsSync(join(homePlain, '.codex', 'auth.json')), true, 'a login that plain calls use must stay');
  assert.equal(plain1.brainCopyUsed, 'a plain codex call signs in with it');
  assert.equal(plain1.actions, undefined, 'nothing is tried on a login in use');
  const laptop1 = first.results.find(r => r.host === 'laptop')!;
  assert.equal(existsSync(join(homeLaptop, '.codex', 'auth.json')), true, 'a laptop keeps its own login file');
  assert.equal(laptop1.actions, undefined, 'nothing is tried on a laptop');
  // The remote script decides again by itself, whatever the sweep saw.
  assert.equal(await liveApply(policy, ssh, root, root)('brain-copy-cleanup', hostFact('worker-plain'), []), false);
  assert.equal(existsSync(join(homePlain, '.codex', 'auth.json')), true, 'the cleanup itself must refuse too');

  // Second sweep must not re-open WATCH on worker-valid.
  const second = await runSweep(now + 60_000);
  const valid2 = second.results.find(r => r.host === 'worker-valid')!;
  assert.equal(valid2.brainCopyWatch, undefined);
  assert.equal(failures(root).filter(r => r.ref === 'worker-valid' && r.line === WATCH_LINE && r.closed === undefined).length, 0);

  const kept = failures(root).filter(r => r.ref === 'worker-plain' && r.line === WATCH_LINE);
  assert.deepEqual(kept.map(r => [r.closed, r.count]), [[undefined, 1]], 'a login kept on purpose is one open row, not one more failure each sweep');
  assert.match(kept[0]!.evidence!, /Kept: a plain codex call signs in with it/);

  ctx.recorder.event('brain-copy-cleanup-verified', { validActions: valid1.actions, revokedWatch: revoked1.brainCopyWatch, plainKept: plain1.brainCopyUsed });
  return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}


  return mainRun;
}

const runMainScene = mainScene();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FAIL-STRUCT-DAF93C46E88D026D40FA-173',
  title: 'Preserve login safeguards and verify lease-aware worker cleanup',
  async run(ctx) {
    const main = await runMainScene(ctx);
    if (!main.ok) return main;
    return prRun(ctx);
  },
}];
