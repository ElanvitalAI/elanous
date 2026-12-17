import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LeaseLockError, resRoot, withLeaseLock } from '../../res-graphs/burst.js';
import { seatStateRoot } from '../../loop-agent/bodies/run-lifecycle-shared.js';
// WIN-LEASE-SSH-ALIAS (0.4.18 P0 · 12-17) — a leased Windows VM answers to its ledger name over ssh without touching ~/.ssh/config.
//
// S: the Skydive scenario runner calls `ssh <ledger host>` / `scp … <host>:`. A leased Azure VM (`eln res lease request --provider azure
//    --os windows11`) has an ip and a vm name on its ledger row, but no `Host` line anywhere — the name does not resolve.
// C: the user's ~/.ssh/config is the person's file (never edited by the door); a VM that is gone must leave no alias behind.
// A: one managed file under the res state root (`<res root>/lease-ssh/config` · dir 0700 · file 0600) holding one
//    `# BEGIN elanous-lease <host>` … `# END elanous-lease <host>` block per alias, written atomically under a lock. Callers add
//    `-F <file>` only for a host that has a block (`leaseSshArgs`) — every other host keeps reading ~/.ssh/config.
// 세 얼굴: 관측 = the file itself (`ssh -G -F <file> <host>`) ⊕ the lease row's `sshAlias` (`eln res lease list --json`) /
//          판단 근거 = graphs/policies/res-vm-providers.yaml `ssh_alias` (default identity) ⊕ the ledger row (active · vm · ip) /
//          수복과 인계 = the vm lease stop path removes the block and its known_hosts lines (잔재 0); a failed removal keeps the row stopping.

export interface LeaseSshAlias { host: string; ip: string; user: string; identityFile: string; knownHostsFile?: string }

const HOST = /^[a-zA-Z0-9][\w.-]*$/;
const USER = /^[a-z_][a-z0-9_-]*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const begin = (host: string) => `# BEGIN elanous-lease ${host}`;
const end = (host: string) => `# END elanous-lease ${host}`;

/** `<res root>/lease-ssh/config` — the same root `eln res lease` keeps its ledger in. */
export function leaseSshPath(root?: string): string {
  return join(root ?? resRoot(seatStateRoot()), 'lease-ssh', 'config');
}
export const leaseKnownHostsPath = (path: string) => join(dirname(path), 'known_hosts');

function checkHost(host: string): void { if (!HOST.test(host)) throw new Error(`lease ssh alias: bad host «${host}»`); }
function checkPath(p: string, what: string): void {
  if (!p || /["\r\n\0]/.test(p)) throw new Error(`lease ssh alias: bad ${what}`);
}

function read(path: string): string { return existsSync(path) ? readFileSync(path, 'utf8') : ''; }

/** Drop the block of `host` (and nothing else). */
function without(text: string, host: string): string {
  const lines = text.split('\n'); const out: string[] = []; let skip = false;
  for (const line of lines) {
    if (line === begin(host)) { skip = true; continue; }
    if (skip) { if (line === end(host)) skip = false; continue; }
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
}

function blockOf(text: string, host: string): string | null {
  const i = text.indexOf(begin(host) + '\n'); if (i < 0) return null;
  const j = text.indexOf(end(host), i); return j < 0 ? null : text.slice(i, j);
}

function locked<T>(path: string, fn: () => T): T {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
  const until = Date.now() + 5_000; // 출처: a block write is a few ms — 5 s of contention means a dead holder; fail closed
  for (;;) {
    try { return withLeaseLock(dir, 'lease-ssh', fn); } catch (e) {
      if (!(e instanceof LeaseLockError) || Date.now() > until) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

function replace(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 }); chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** Write (or overwrite) the managed block for `a.host`. Input outside the allowed shapes is refused (no ssh_config injection). */
export function writeLeaseSshAlias(a: LeaseSshAlias, path = leaseSshPath()): string {
  checkHost(a.host);
  if (!IPV4.test(a.ip)) throw new Error(`lease ssh alias: bad ip «${a.ip}»`);
  if (!USER.test(a.user)) throw new Error(`lease ssh alias: bad user «${a.user}»`);
  checkPath(a.identityFile, 'identity file'); checkPath(path, 'config path');
  const known = a.knownHostsFile ?? leaseKnownHostsPath(path); checkPath(known, 'known_hosts path');
  const block = [begin(a.host), `Host ${a.host}`, `  HostName ${a.ip}`, `  User ${a.user}`, `  IdentityFile "${a.identityFile}"`,
    '  IdentitiesOnly yes', `  UserKnownHostsFile "${known}"`, '  HashKnownHosts no', '  StrictHostKeyChecking accept-new', end(a.host)].join('\n');
  locked(path, () => {
    const old = blockOf(read(path), a.host);
    const oldIp = old && /^\s*HostName (\S+)$/m.exec(old)?.[1];
    if (oldIp && oldIp !== a.ip) forgetKnown(known, oldIp); // a re-made VM on a new ip: its old key must not linger
    const rest = without(read(path), a.host).trimEnd();
    replace(path, (rest ? rest + '\n\n' : '') + block + '\n');
  });
  return path;
}

/** Drop the known_hosts lines of `names` — plain lines by name, hashed (`|1|`) lines through `ssh-keygen -R` (a failure throws). */
function forgetKnown(known: string, ...names: string[]): void {
  if (!existsSync(known)) return;
  const lines = readFileSync(known, 'utf8').split('\n');
  const keep = lines.filter((line) => {
    const hosts = line.split(/\s+/)[0]?.split(',') ?? [];
    return !hosts.some((h) => names.includes(h.replace(/^\[([^\]]+)\](:\d+)?$/, '$1')));
  });
  if (keep.length !== lines.length) replace(known, keep.join('\n'));
  if (!keep.some((line) => line.startsWith('|1|'))) return;
  for (const name of names) {
    const r = spawnSync('ssh-keygen', ['-R', name, '-f', known], { stdio: 'ignore' });
    if (r.error || r.status !== 0) throw new Error(`lease ssh alias: ssh-keygen -R ${name} failed on ${known}`);
  }
  rmSync(`${known}.old`, { force: true }); // ssh-keygen's backup — 잔재 0
  chmodSync(known, 0o600);
}

/** Remove the known_hosts lines of `host` first, then its block (a failed key removal keeps the block — the caller retries).
 *  true = both done · false = there was no block · a failure throws. */
export function removeLeaseSshAlias(host: string, path = leaseSshPath()): boolean {
  checkHost(host);
  if (!existsSync(path)) return false;
  return locked(path, () => {
    const text = read(path); const old = blockOf(text, host);
    if (old === null) return false;
    const ip = /^\s*HostName (\S+)$/m.exec(old)?.[1];
    const known = /^\s*UserKnownHostsFile "([^"]+)"$/m.exec(old)?.[1] ?? leaseKnownHostsPath(path);
    forgetKnown(known, host, ...(ip ? [ip] : []));
    replace(path, without(text, host));
    return true;
  });
}

/** The managed file as it is now (null = absent) — taken before a change so a failed ledger save can put it back. */
export function snapshotLeaseSsh(path = leaseSshPath()): string | null { return existsSync(path) ? readFileSync(path, 'utf8') : null; }
export function restoreLeaseSsh(snap: string | null, path = leaseSshPath()): void {
  locked(path, () => { if (snap === null) rmSync(path, { force: true }); else replace(path, snap); });
}

/** ssh/scp options that make `host` resolve: `['-F', path]` when the managed file has its block, else `[]` (~/.ssh/config as before). */
export function leaseSshArgs(host: string, path = leaseSshPath()): string[] {
  if (!HOST.test(host)) return [];
  try { return blockOf(read(path), host) === null ? [] : ['-F', path]; } catch { return []; }
}
