import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { leaseKnownHostsPath, leaseSshArgs, leaseSshPath, removeLeaseSshAlias, writeLeaseSshAlias } from './lease-ssh.js';
import { registerResCommands } from '../../cli/res-cli.js';
import { emptyFakeVmState, fakeVmCloud } from '../../res-graphs/vm-lease-fake.js';
import { applyVmSshAlias, loadVmLeases, loadVmPolicy, requestVm, requestVmStop, tickVmLeases } from '../../res-graphs/vm-lease.js';
import { leasesLockPath } from '../../res-graphs/burst.js';

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'lease-ssh-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const alias = (o: Partial<{ host: string; ip: string; user: string; identityFile: string }> = {}) =>
  ({ host: 'win-lease-a', ip: '20.1.2.3', user: 'runner', identityFile: '~/.ssh/id_test', ...o });
/** `ssh -G` resolves the config with no network. */
const resolved = (path: string, host: string) => {
  const r = spawnSync('ssh', ['-G', '-F', path, host], { encoding: 'utf8' });
  expect(r.status).toBe(0);
  return Object.fromEntries(r.stdout.split('\n').map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]));
};

/** known_hosts with hashed (`|1|`) lines for `ips` — the form a user-wide HashKnownHosts yes would have left. */
function hashedKnown(dir: string, known: string, ips: string[]) {
  const key = join(dir, 'k');
  if (!existsSync(key)) expect(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]).status).toBe(0);
  const pub = readFileSync(key + '.pub', 'utf8').split(' ').slice(0, 2).join(' ');
  writeFileSync(known, ips.map((ip) => `${ip} ${pub}\n`).join(''));
  expect(spawnSync('ssh-keygen', ['-H', '-f', known]).status).toBe(0);
  rmSync(known + '.old', { force: true });
  expect(readFileSync(known, 'utf8').startsWith('|1|')).toBe(true);
}
const knows = (known: string, name: string) => spawnSync('ssh-keygen', ['-F', name, '-f', known]).status === 0;

describe('WIN-LEASE-SSH-ALIAS · managed ssh config', () => {
  test('write → ssh -G resolves hostname/user · 0600/0700 · overwrite keeps one block · other hosts untouched', () => {
    const path = leaseSshPath(temp());
    writeLeaseSshAlias(alias(), path);
    writeLeaseSshAlias(alias({ host: 'win-lease-b', ip: '20.1.2.4' }), path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(path, '..')).mode & 0o777).toBe(0o700);
    let g = resolved(path, 'win-lease-a');
    expect(g.hostname).toBe('20.1.2.3'); expect(g.user).toBe('runner');
    expect(g.stricthostkeychecking).toBe('accept-new'); expect(g.identitiesonly).toBe('yes');
    expect(g.userknownhostsfile).toContain(leaseKnownHostsPath(path));
    writeLeaseSshAlias(alias({ ip: '20.1.2.9', user: 'other' }), path);
    const text = readFileSync(path, 'utf8');
    expect(text.match(/# BEGIN elanous-lease win-lease-a\n/g)).toHaveLength(1);
    g = resolved(path, 'win-lease-a');
    expect(g.hostname).toBe('20.1.2.9'); expect(g.user).toBe('other');
    expect(resolved(path, 'win-lease-b').hostname).toBe('20.1.2.4');
    expect(leaseSshArgs('win-lease-a', path)).toEqual(['-F', path]);
    expect(leaseSshArgs('some-ledger-host', path)).toEqual([]);
    expect(leaseSshArgs('win-lease-a', join(temp(), 'absent'))).toEqual([]);
  });

  test('remove drops the block and its known_hosts lines only', () => {
    const path = leaseSshPath(temp());
    writeLeaseSshAlias(alias(), path);
    writeLeaseSshAlias(alias({ host: 'win-lease-b', ip: '20.1.2.4' }), path);
    writeFileSync(leaseKnownHostsPath(path), '20.1.2.3 ssh-ed25519 AAAA\n20.1.2.4 ssh-ed25519 BBBB\n');
    expect(removeLeaseSshAlias('win-lease-a', path)).toBe(true);
    expect(removeLeaseSshAlias('win-lease-a', path)).toBe(false);
    expect(readFileSync(path, 'utf8')).not.toContain('win-lease-a');
    expect(leaseSshArgs('win-lease-a', path)).toEqual([]);
    expect(leaseSshArgs('win-lease-b', path)).toEqual(['-F', path]);
    expect(readFileSync(leaseKnownHostsPath(path), 'utf8')).toBe('20.1.2.4 ssh-ed25519 BBBB\n');
  });

  test('input outside the allowed shapes is refused (no ssh_config injection)', () => {
    const path = leaseSshPath(temp());
    for (const bad of [alias({ host: 'a\nProxyCommand x' }), alias({ host: '-oProxy' }), alias({ host: 'a b' }), alias({ ip: '1.2.3.256' }),
      alias({ ip: 'evil.example' }), alias({ user: 'Root' }), alias({ user: 'a;b' }), alias({ identityFile: 'x"\nProxyCommand y' })])
      expect(() => writeLeaseSshAlias(bad, path)).toThrow();
    expect(existsSync(path)).toBe(false);
  });

  test('hashed known_hosts lines are removed through ssh-keygen -R on remove and on an ip rewrite (block says HashKnownHosts no)', () => {
    const dir = temp(); const path = leaseSshPath(dir); const known = leaseKnownHostsPath(path);
    writeLeaseSshAlias(alias(), path);
    expect(resolved(path, 'win-lease-a').hashknownhosts).toBe('no');
    hashedKnown(dir, known, ['20.1.2.3', '20.1.2.4']);
    writeLeaseSshAlias(alias({ ip: '20.1.2.9' }), path); // the VM was re-made on a new ip: the old key goes
    expect(knows(known, '20.1.2.3')).toBe(false); expect(knows(known, '20.1.2.4')).toBe(true);
    hashedKnown(dir, known, ['20.1.2.9', '20.1.2.4']);
    expect(removeLeaseSshAlias('win-lease-a', path)).toBe(true);
    expect(knows(known, '20.1.2.9')).toBe(false); expect(knows(known, '20.1.2.4')).toBe(true);
    expect(existsSync(known + '.old')).toBe(false);
  });

  test('a failed known_hosts removal keeps the block (the caller retries) — true only when both are gone', () => {
    const path = leaseSshPath(temp());
    writeLeaseSshAlias(alias(), path);
    mkdirSync(leaseKnownHostsPath(path)); // 실패 주입: known_hosts cannot be read as a file
    expect(() => removeLeaseSshAlias('win-lease-a', path)).toThrow();
    expect(leaseSshArgs('win-lease-a', path)).toEqual(['-F', path]);
    rmSync(leaseKnownHostsPath(path), { recursive: true });
    expect(removeLeaseSshAlias('win-lease-a', path)).toBe(true);
    expect(leaseSshArgs('win-lease-a', path)).toEqual([]);
  });
});

/** A ledger with `n` active Windows vm leases on the fake cloud ⊕ the CLI door. */
function world(n: number) {
  const root = temp();
  const policy = loadVmPolicy();
  const cloud = fakeVmCloud(emptyFakeVmState());
  const vault = new Map<string, string>();
  const deps = { cloud, policy, secrets: { set: (k: string, v: string) => { vault.set(k, v); }, get: (k: string) => vault.get(k), delete: (k: string) => { vault.delete(k); } } };
  for (let i = 0; i < n; i += 1) {
    const out = requestVm(root, policy, { provider: 'azure', os: 'windows11', ttlMin: 120, budgetUsd: null, reason: 'skydive', requester: 'OP',
      subscription: cloud.subscription(), egressIp: cloud.egressIp() }, new Date());
    if (!out.ok) throw Error(out.message);
  }
  tickVmLeases(root, deps);
  const cli = async (...args: string[]) => {
    const program = new Command().exitOverride(); registerResCommands(program);
    const before = process.exitCode;
    process.exitCode = 0;
    try {
      await program.parseAsync(['node', 'eln', 'res', 'lease', 'ssh-alias', ...args, '--root', root]);
      return process.exitCode;
    } finally { process.exitCode = before ?? 0; }
  };
  return { root, policy, cloud, deps, cli, path: leaseSshPath(root), rows: () => loadVmLeases(root) };
}

describe('WIN-LEASE-SSH-ALIAS · eln res lease ssh-alias', () => {
  test('CLI scene: active vm row → ssh-alias writes a block and records it · --remove clears both · stop removes it too (잔재 0)', async () => {
    const w = world(1);
    const row = w.rows()[0]!;
    expect(row.state).toBe('active');
    const ip = row.resources.ip!;
    expect(await w.cli(row.id, '--host', 'win-lease-a')).toBe(2); // --user is an argument, never a literal
    expect(await w.cli(row.id, '--host', 'win-lease-a', '--user', 'runner')).toBe(0);
    expect(resolved(w.path, 'win-lease-a')).toMatchObject({ hostname: ip, user: 'runner' });
    expect(readFileSync(w.path, 'utf8')).toContain(`IdentityFile "${(w.policy.providers.azure as { sshAlias?: { identityFile: string } }).sshAlias!.identityFile}"`);
    expect(w.rows()[0]!.sshAlias).toEqual({ host: 'win-lease-a', user: 'runner' });
    expect(await w.cli(row.id, '--remove', '--host', 'win-lease-b')).toBe(2); // not the host on the row
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual(['-F', w.path]);
    expect(await w.cli(row.id, '--remove')).toBe(0);
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual([]);
    expect(w.rows()[0]!.sshAlias).toBeUndefined();
    expect(await w.cli(row.id, '--host', 'win-lease-a', '--user', 'runner', '--identity', '~/.ssh/other')).toBe(0);
    requestVmStop(w.root, row.id, new Date());
    expect(await w.cli(row.id, '--host', 'win-lease-c', '--user', 'runner')).toBe(2); // a stopping lease gets no alias
    expect(leaseSshArgs('win-lease-c', w.path)).toEqual([]);
    tickVmLeases(w.root, w.deps);
    const done = w.rows()[0]!;
    expect(done.state).toBe('stopped'); expect(done.sshAlias).toBeUndefined();
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual([]);
  });

  test('a failed file write records nothing · a host another live lease holds is refused · stop removes only its own alias', async () => {
    const w = world(2);
    const [a, b] = w.rows();
    mkdirSync(w.path, { recursive: true }); // 실패 주입: the config path is a directory
    expect(await w.cli(a!.id, '--host', 'win-lease-a', '--user', 'runner')).toBe(2);
    expect(w.rows()[0]!.sshAlias).toBeUndefined();
    rmSync(w.path, { recursive: true });
    expect(await w.cli(a!.id, '--host', 'win-lease-a', '--user', 'runner')).toBe(0);
    expect(await w.cli(b!.id, '--host', 'win-lease-a', '--user', 'runner')).toBe(2); // held by a
    expect(w.rows()[1]!.sshAlias).toBeUndefined();
    expect(resolved(w.path, 'win-lease-a').hostname).toBe(a!.resources.ip!);
    expect(await w.cli(b!.id, '--host', 'win-lease-b', '--user', 'runner')).toBe(0);
    requestVmStop(w.root, b!.id, new Date());
    tickVmLeases(w.root, w.deps);
    expect(w.rows().map((r) => r.state)).toEqual(['active', 'stopped']);
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual(['-F', w.path]);
    expect(leaseSshArgs('win-lease-b', w.path)).toEqual([]);
  });

  test('a failed alias removal keeps the row stopping with its alias · the next tick finishes it', async () => {
    const w = world(1);
    const row = w.rows()[0]!;
    expect(await w.cli(row.id, '--host', 'win-lease-a', '--user', 'runner')).toBe(0);
    mkdirSync(leaseKnownHostsPath(w.path)); // 실패 주입
    requestVmStop(w.root, row.id, new Date());
    tickVmLeases(w.root, w.deps);
    expect(w.rows()[0]).toMatchObject({ state: 'stopping', sshAlias: { host: 'win-lease-a' } });
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual(['-F', w.path]);
    rmSync(leaseKnownHostsPath(w.path), { recursive: true });
    tickVmLeases(w.root, w.deps);
    expect(w.rows()[0]!.state).toBe('stopped'); expect(w.rows()[0]!.sshAlias).toBeUndefined();
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual([]);
  });

  test('cross scene: an alias cleared by ssh-alias while a tick runs is not written back from the tick snapshot', async () => {
    const w = world(1);
    const row = w.rows()[0]!;
    expect(await w.cli(row.id, '--host', 'win-lease-a', '--user', 'runner')).toBe(0);
    const power = w.cloud.power.bind(w.cloud);
    // mid-tick: the person removes the alias, then the cloud reports the spot VM gone → the tick saves the evicted row
    const cloud = { ...w.cloud, power: (t: Parameters<typeof power>[0]) => {
      applyVmSshAlias(w.root, row.id, null, new Date()); void power(t); return 'absent' as const;
    } };
    tickVmLeases(w.root, { ...w.deps, cloud });
    expect(w.rows()[0]!.evictions).toBe(1); // evicted → re-made in the same tick: every save went through the re-read
    expect(w.rows()[0]!.sshAlias).toBeUndefined();
  });

  test('the stop path removes hashed known_hosts lines of its VM too', async () => {
    const w = world(1);
    const row = w.rows()[0]!;
    expect(await w.cli(row.id, '--host', 'win-lease-a', '--user', 'runner')).toBe(0);
    hashedKnown(w.root, leaseKnownHostsPath(w.path), [row.resources.ip!, '20.1.2.4']);
    requestVmStop(w.root, row.id, new Date());
    tickVmLeases(w.root, w.deps);
    expect(w.rows()[0]!.state).toBe('stopped');
    expect(knows(leaseKnownHostsPath(w.path), row.resources.ip!)).toBe(false);
    expect(knows(leaseKnownHostsPath(w.path), '20.1.2.4')).toBe(true);
  });

  test('a failed ledger save puts the file back · a rename whose old removal fails keeps the old alias (retry) and writes nothing new', async () => {
    const w = world(1);
    const row = w.rows()[0]!;
    const identityFile = '~/.ssh/id_test';
    const boom = () => { throw Error('ledger save failed'); };
    expect(() => applyVmSshAlias(w.root, row.id, { host: 'win-lease-a', user: 'runner', identityFile }, new Date(), { saveRows: boom })).toThrow();
    expect(existsSync(w.path)).toBe(false); expect(w.rows()[0]!.sshAlias).toBeUndefined();
    applyVmSshAlias(w.root, row.id, { host: 'win-lease-a', user: 'runner', identityFile }, new Date());
    const before = readFileSync(w.path, 'utf8');
    expect(() => applyVmSshAlias(w.root, row.id, null, new Date(), { saveRows: boom })).toThrow();
    expect(readFileSync(w.path, 'utf8')).toBe(before); expect(w.rows()[0]!.sshAlias?.host).toBe('win-lease-a');
    mkdirSync(leaseKnownHostsPath(w.path)); // 실패 주입: the old alias cannot be removed
    expect(await w.cli(row.id, '--host', 'win-lease-b', '--user', 'runner')).toBe(2);
    expect(w.rows()[0]!.sshAlias?.host).toBe('win-lease-a');
    expect(readFileSync(w.path, 'utf8')).toBe(before); expect(leaseSshArgs('win-lease-b', w.path)).toEqual([]);
    rmSync(leaseKnownHostsPath(w.path), { recursive: true });
    expect(await w.cli(row.id, '--host', 'win-lease-b', '--user', 'runner')).toBe(0); // the retry finishes the rename
    expect(w.rows()[0]!.sshAlias?.host).toBe('win-lease-b');
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual([]); expect(leaseSshArgs('win-lease-b', w.path)).toEqual(['-F', w.path]);
  });

  test('cross scene: one vm-lease lock — a held lock refuses ssh-alias · a CLI during a tick stop leaves no orphan · two leases racing for one host: one wins', async () => {
    const w = world(2);
    const [a, b] = w.rows();
    // the lock is held (as the tick's stop cleanup holds it): ssh-alias is refused, nothing is written
    mkdirSync(leasesLockPath(w.root));
    const held = await w.cli(a!.id, '--host', 'win-lease-a', '--user', 'runner');
    rmSync(leasesLockPath(w.root), { recursive: true });
    expect(held).toBe(2); expect(existsSync(w.path)).toBe(false); expect(w.rows()[0]!.sshAlias).toBeUndefined();
    // two leases ask for the same host at once: exactly one holds it, the file names one ip
    const codes = await Promise.all([w.cli(a!.id, '--host', 'win-lease-a', '--user', 'runner'), w.cli(b!.id, '--host', 'win-lease-a', '--user', 'runner')]);
    expect(codes.filter((c) => c === 0)).toHaveLength(1);
    const owner = w.rows().filter((r) => r.sshAlias?.host === 'win-lease-a');
    expect(owner).toHaveLength(1);
    expect(resolved(w.path, 'win-lease-a').hostname).toBe(owner[0]!.resources.ip!);
    // a CLI write arriving while the owner's stop runs (mid-tick, between the group delete and the alias cleanup) is refused
    const deleteGroup = w.cloud.deleteGroup.bind(w.cloud);
    let mid = '';
    const write = { host: 'win-lease-z', user: 'runner', identityFile: '~/.ssh/id_test' };
    const cloud = { ...w.cloud, deleteGroup: (t: Parameters<typeof deleteGroup>[0]) => {
      deleteGroup(t);
      try { applyVmSshAlias(w.root, owner[0]!.id, write, new Date()); } catch (e) { mid = String((e as Error).message); }
    } };
    requestVmStop(w.root, owner[0]!.id, new Date());
    tickVmLeases(w.root, { ...w.deps, cloud });
    expect(mid).toContain('stopping');
    expect(w.rows().filter((r) => r.sshAlias)).toEqual([]);
    expect(leaseSshArgs('win-lease-a', w.path)).toEqual([]); expect(leaseSshArgs('win-lease-z', w.path)).toEqual([]);
  });
});
