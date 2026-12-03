// SIMKIT-PORT-FIXTURES — the isolation contract of one sim run: its own state root, config dir and port block.
//
// S: agents (eln children, Claude subagents, Elans) run sims side by side on one host (gcp4 runs 8 children).
// C: a scene that starts a daemon / fake server / `--test` CLI used the default state dir and fixed ports → two parallel sims
//    shared a config dir or fought over one port, and a red was the neighbour's fault.
// A: allocateSimIsolation hands every run
//      stateRoot   <parent>/<runId>/state   — ELANOUS_STATE_DIR · the kernel's test root
//      configDir   <parent>/<runId>/config  — ELANOUS_CONFIG_DIR (never the operator's config)
//      tmpDir      <parent>/<runId>/tmp     — TMPDIR (a read-only sandbox view still lets a scene mkdtemp)
//      ports       a block of `port_block` ports claimed by an O_EXCL lock file per slot (host-wide), each port test-bound
//    and `env()` — the variables a scene, child process or sandbox runner reads (simkitPorts() below). release() drops the lock.
//    A lock whose holder pid is gone or older than stale_lock_ms is taken over (a killed run never leaks its slot forever).
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimKitIsolationPolicy } from './policy.js';

export const SIMKIT_ENV = {
  stateDir: 'ELANOUS_STATE_DIR',
  configDir: 'ELANOUS_CONFIG_DIR',
  portBase: 'ELANOUS_SIMKIT_PORT_BASE',
  portCount: 'ELANOUS_SIMKIT_PORT_COUNT',
  runId: 'ELANOUS_SIMKIT_RUN_ID',
  tmpDir: 'TMPDIR',
} as const;

export interface SimIsolation {
  readonly runId: string;
  readonly root: string;
  readonly stateRoot: string;
  readonly configDir: string;
  /** TMPDIR of the run — inside root, so a read-only sandbox view (bwrap) still lets scenes mkdtemp. */
  readonly tmpDir: string;
  readonly slot: number;
  readonly ports: readonly number[];
  env(): Readonly<Record<string, string>>;
  release(): void;
}

export interface SimIsolationDeps {
  /** Host-wide lock directory parent (default os tmpdir). */
  readonly lockParent?: string;
  /** Can this port be bound right now? Default: bind + close on probe_host. */
  readonly portFree?: (port: number, host: string) => Promise<boolean>;
  readonly pidAlive?: (pid: number) => boolean;
  readonly now?: () => number;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export function defaultPortFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.once('error', () => resolvePort(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolvePort(true)));
  });
}
function defaultPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** First slot tried for a run id — deterministic, so a re-run lands on the same ports when they are free. */
export function simkitHomeSlot(runId: string, slots: number): number {
  return createHash('sha256').update(runId).digest().readUInt32LE(0) % slots;
}

function tryLock(file: string, deps: Required<Pick<SimIsolationDeps, 'pidAlive' | 'now'>>, staleMs: number): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      writeSync(fd, `${process.pid} ${deps.now()}\n`);
      closeSync(fd);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Taken: take over only a dead holder or a stale lock; a malformed lock counts by its mtime.
      let pid = Number.NaN; let at = Number.NaN;
      try { [pid, at] = readFileSync(file, 'utf8').trim().split(/\s+/u).map(Number) as [number, number]; } catch { /* raced away */ }
      if (!Number.isFinite(at)) { try { at = statSync(file).mtimeMs; } catch { continue; } }
      const dead = Number.isInteger(pid) && pid > 0 && !deps.pidAlive(pid);
      if (!dead && deps.now() - at < staleMs) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

/**
 * Claim an isolated sandbox for one sim run. `parent` holds `<runId>/{state,config}`. Throws when every slot is taken
 * (the message names the lock dir) — never hands out a shared port.
 */
export async function allocateSimIsolation(runId: string, parent: string, policy: SimKitIsolationPolicy, deps: SimIsolationDeps = {}): Promise<SimIsolation> {
  if (!RUN_ID.test(runId)) throw new Error(`simkit run id is invalid: ${runId}`);
  const portFree = deps.portFree ?? defaultPortFree;
  const lockDeps = { pidAlive: deps.pidAlive ?? defaultPidAlive, now: deps.now ?? Date.now };
  const lockDir = join(deps.lockParent ?? tmpdir(), policy.lockDir);
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const home = simkitHomeSlot(runId, policy.portSlots);
  for (let i = 0; i < policy.portSlots; i++) {
    const slot = (home + i) % policy.portSlots;
    const lockFile = join(lockDir, `slot-${slot}.lock`);
    if (!tryLock(lockFile, lockDeps, policy.staleLockMs)) continue;
    const ports = Array.from({ length: policy.portBlock }, (_, k) => policy.portBase + slot * policy.portBlock + k);
    let allFree = true;
    for (const port of ports) if (!await portFree(port, policy.probeHost)) { allFree = false; break; }
    if (!allFree) { rmSync(lockFile, { force: true }); continue; }
    const root = join(parent, runId);
    const stateRoot = join(root, 'state');
    const configDir = join(root, 'config');
    const tmpDir = join(root, 'tmp');
    for (const dir of [stateRoot, configDir, tmpDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    let released = false;
    return {
      runId, root, stateRoot, configDir, tmpDir, slot, ports,
      env: () => ({ [SIMKIT_ENV.stateDir]: stateRoot, [SIMKIT_ENV.configDir]: configDir, [SIMKIT_ENV.portBase]: String(ports[0]),
        [SIMKIT_ENV.portCount]: String(ports.length), [SIMKIT_ENV.runId]: runId, [SIMKIT_ENV.tmpDir]: tmpDir }),
      release: () => { if (!released) { released = true; rmSync(lockFile, { force: true }); } },
    };
  }
  throw new Error(`simkit: all ${policy.portSlots} port slots are taken (locks in ${lockDir})`);
}

/**
 * For scene authors: the port block of this run. Inside a run it reads the env the kit set; outside one (a plain unit test)
 * it throws — a scene never falls back to a fixed port.
 */
export function simkitPorts(env: NodeJS.ProcessEnv = process.env): readonly number[] {
  const base = Number(env[SIMKIT_ENV.portBase]);
  const count = Number(env[SIMKIT_ENV.portCount]);
  if (!Number.isInteger(base) || !Number.isInteger(count) || count < 1)
    throw new Error(`simkit: no port block in env (${SIMKIT_ENV.portBase}/${SIMKIT_ENV.portCount}) — run the scene through \`eln sim run\``);
  return Array.from({ length: count }, (_, k) => base + k);
}
