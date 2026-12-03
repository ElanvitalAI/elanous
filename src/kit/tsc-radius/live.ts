// TSC-RADIUS live ports — the per-host ledger file (O_EXCL lock file · stale lock broken by age or dead holder), /proc/meminfo
// (os.totalmem/freemem where it does not exist), pid liveness. The policy is graphs/policies/tsc-radius.yaml.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { freemem, homedir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { acquireSlot, parseTscRadiusPolicy, pickCompiler, releaseSlot, type Compiler, SLOT_KINDS, type HostMemory, type SlotEntry, type SlotKind, type SlotPorts, type TscRadiusPolicy } from './index.js';

export const TSC_RADIUS_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/tsc-radius.yaml');

export function expandHome(path: string): string {
  return path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

export function loadTscRadiusPolicy(path = process.env.ELANOUS_TSC_RADIUS_POLICY ?? TSC_RADIUS_POLICY_PATH): TscRadiusPolicy {
  const policy = parseTscRadiusPolicy(readFileSync(path, 'utf8'));
  // Tests and sims point the ledger / cache at a scratch directory without editing the policy file.
  if (process.env.ELANOUS_TSC_SLOT_DIR) policy.slots.dir = process.env.ELANOUS_TSC_SLOT_DIR;
  if (process.env.ELANOUS_TSC_BASE_CACHE_DIR) policy.baseCache.dir = process.env.ELANOUS_TSC_BASE_CACHE_DIR;
  return policy;
}

/** /proc/meminfo (Linux) · os.totalmem/freemem elsewhere (macOS has no MemAvailable — freemem undercounts, the safe side). */
export function hostMemory(meminfo = '/proc/meminfo'): HostMemory {
  try {
    const text = readFileSync(meminfo, 'utf8');
    const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
    const total = kb('MemTotal'); const avail = kb('MemAvailable');
    if (total > 0 && avail >= 0) return { totalGb: total / 1048576, availableGb: avail / 1048576 };
  } catch { /* not Linux */ }
  return { totalGb: totalmem() / 1073741824, availableGb: freemem() / 1073741824 };
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (cause) { return (cause as NodeJS.ErrnoException).code === 'EPERM'; }
}

function sleepMs(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

export function fileSlotPorts(policy: TscRadiusPolicy['slots'], log: (line: string) => void = (line) => console.error(line)): SlotPorts {
  const dir = expandHome(policy.dir);
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'ledger.json');
  const lockFile = join(dir, 'ledger.lock');
  return {
    now: () => Date.now(),
    alive: pidAlive,
    memory: () => hostMemory(),
    lock() {
      try { closeSync(openSync(lockFile, 'wx')); writeFileSync(lockFile, String(process.pid)); return true; }
      catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
        try {
          const holder = Number(readFileSync(lockFile, 'utf8').trim());
          const age = Date.now() - statSync(lockFile).mtimeMs;
          if (age > policy.lockStaleSec * 1000 || (holder > 0 && !pidAlive(holder))) { unlinkSync(lockFile); log(`TSC_SLOT broke-stale-lock holder=${holder || '?'} age=${Math.round(age / 1000)}s`); }
        } catch { /* raced with its release — retry next poll */ }
        return false;
      }
    },
    unlock() { try { unlinkSync(lockFile); } catch { /* already broken as stale */ } },
    read() {
      if (!existsSync(ledger)) return [];
      try {
        const parsed = JSON.parse(readFileSync(ledger, 'utf8')) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((e): e is SlotEntry => !!e && typeof e === 'object' && typeof (e as SlotEntry).pid === 'number'
          && SLOT_KINDS.includes((e as SlotEntry).kind) && typeof (e as SlotEntry).gb === 'number' && typeof (e as SlotEntry).startedAt === 'number');
      } catch { log('TSC_SLOT ledger unreadable — treated as empty (MemAvailable still guards)'); return []; }
    },
    write(entries) {
      const tmp = `${ledger}.${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(entries)}\n`);
      renameSync(tmp, ledger);
    },
    sleep: sleepMs,
    log,
  };
}

/**
 * Run `body` holding one `kind` slot of this host's ledger (waits up to wait_sec in the host queue). `ELANOUS_TSC_SLOTS=0` = no
 * ledger (unit tests of callers) · an unreadable policy = no ledger with a log line (a broken YAML must not stop every typecheck).
 */
export function withTscSlot<T>(kind: SlotKind, owner: string, body: () => T, log: (line: string) => void = (line) => console.error(line), compiler: 'tsc' | 'tsgo' = 'tsc'): T | { refused: string } {
  if (process.env.ELANOUS_TSC_SLOTS === '0') return body();
  let policy: TscRadiusPolicy;
  try { policy = loadTscRadiusPolicy(); }
  catch (cause) { log(`TSC_SLOT policy unreadable — running without the ledger (${String(cause).slice(0, 120)})`); return body(); }
  const ports = fileSlotPorts(policy.slots, log);
  const gb = compiler === 'tsgo' ? policy.slots.gbTsgo[kind] : policy.slots.gb[kind];
  const got = acquireSlot(kind, { pid: process.pid, owner, gb }, ports, policy.slots);
  if (!got.ok) return { refused: got.why };
  try { return body(); }
  finally { releaseSlot(got.entry, ports, policy.slots); }
}

/** The tsgo version installed in `tree` (node_modules/<tsgo_package>/package.json ⊕ its bin) or null. */
export function installedTsgoVersion(tree: string, pkg: string): string | null {
  try {
    const version = (JSON.parse(readFileSync(join(tree, 'node_modules', pkg, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' && existsSync(join(tree, 'node_modules', pkg, 'bin', 'tsgo')) ? version : null;
  } catch { return null; }
}

/** The judge for `tree` and the script to run with this process's runtime (the .bin shims want `node` on PATH). */
export function resolveCompiler(tree: string, policy: TscRadiusPolicy): { compiler: Compiler; script: string } {
  const compiler = pickCompiler(installedTsgoVersion(tree, policy.compiler.tsgoPackage), policy.compiler);
  return { compiler, script: compiler.name === 'tsgo' ? join(tree, 'node_modules', policy.compiler.tsgoPackage, 'bin', 'tsgo') : join(tree, 'node_modules/typescript/bin/tsc') };
}
