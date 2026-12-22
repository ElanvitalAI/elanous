// The live half of RESIDENCE: policy, the resident process with its one registry row, and the batch's client.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { withOpsValues } from '../kit/ops-values/reader.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { FleetDriver, FleetSpawnInput } from './fleet.js';
import { workerFleetPolicyPath } from './fleet-policy.js';
import { createResidenceClientDriver, openResidenceDoor, probeResidence, RESIDENCE_OPEN, residenceSocket, type ResidenceIdentity, type ResidencePolicy, type ResidenceRun } from './residence-door.js';
import { snapshotCheckpoint } from './spot-checkpoint.js';

export function loadResidencePolicy(path = workerFleetPolicyPath(), stateRoot?: string): ResidencePolicy {
  const raw = (withOpsValues('worker-fleet.yaml', parse(readFileSync(path, 'utf8')), { stateRoot }) as { residence?: Record<string, unknown> }).residence ?? {};
  const n = (key: string, min: number): number => {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new Error(`residence.${key}: a number ≥ ${min} is required`);
    return value;
  };
  return { seats: n('seats', 0), hands: n('hands', 1), heartbeatSec: n('heartbeat_sec', 1), ttlSec: n('ttl_sec', 1), maxRssMb: n('max_rss_mb', 1), maxGoals: n('max_goals', 1),
    idleMin: n('idle_min', 0), startTimeoutSec: n('start_timeout_sec', 1), brainOkMin: n('brain_ok_min', 0), stallLogMs: n('stall_log_ms', 1) };
}

/** Why this residence hands over now · null = it stays. */
export function residenceHandover(p: ResidencePolicy, now: { rssMb: number; served: number; idleMs: number; build: string; bootBuild: string; asked: boolean }): string | null {
  if (now.asked) return 'asked to stop';
  if (now.build !== now.bootBuild) return `new build ${now.build}`;
  if (now.rssMb >= p.maxRssMb) return `memory ${Math.round(now.rssMb)} MB ≥ ${p.maxRssMb}`;
  if (now.served >= p.maxGoals) return `${now.served} goals served`;
  return now.idleMs >= p.idleMin * 60_000 ? 'idle' : null;
}

const rowPrefix = 'residence:';
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
/** Rows whose process is gone or stopped beating: named failed, then removed (the watch history keeps them). What a dead process started
 *  shares its group; the group is ended only while its leader is dead, so a reused pid is never touched. */
export function expireResidences(store: WorkerRegistryStore, ttlSec: number, now: number, self = ''): string[] {
  const dead: string[] = [];
  for (const row of store.listWorkers()) {
    if (!row.id.startsWith(rowPrefix) || row.id === self) continue;
    const pid = Number((JSON.parse(row.capabilitiesJson ?? '{}') as { pid?: number }).pid);
    const running = Number.isSafeInteger(pid) && pid > 1 && alive(pid);
    if (running && now - Date.parse(row.updatedAt) <= ttlSec * 1000) continue;
    if (pid > 1 && !running) try { process.kill(-pid, 'SIGTERM'); } catch { /* no group left */ }
    store.setActualState(row.id, 'failed'); store.deleteWorker(row.id); dead.push(row.id);
  }
  return dead;
}

/** The resident process. It returns when its last goal has left; the row exists for exactly as long as the door or a goal does. */
export async function runResidence(input: {
  readonly who: Omit<ResidenceIdentity, 'id'>; readonly policy: ResidencePolicy; readonly store: WorkerRegistryStore; readonly path?: string;
  readonly driver: Parameters<typeof openResidenceDoor>[0]['driver']; readonly brainRefusal: Parameters<typeof openResidenceDoor>[0]['brainRefusal'];
  readonly inAccount?: Parameters<typeof openResidenceDoor>[0]['inAccount'];
  readonly currentBuild: () => string; readonly signal?: AbortSignal; readonly rssMb?: () => number; readonly beatMs?: number; readonly onOpen?: (id: string) => void;
}): Promise<string> {
  const who: ResidenceIdentity = { ...input.who, id: `${rowPrefix}${randomUUID().slice(0, 12)}` };
  const { store, policy } = input;
  expireResidences(store, policy.ttlSec, Date.now());
  // The row comes first: a door nobody can see in the ledger never opens.
  store.registerWorker({ id: who.id, kind: 'inline-agent', owner: 'fleet', goal: 'subagent residence',
    capabilities: { residence: who.kind, universe: who.universe, build: who.build, seats: policy.seats, active: 0, pid: process.pid } });
  let why = 'failed to open';
  // What a neighbour feels when something holds the loop: the longest gap since the last beat.
  let seen = performance.now(), cpu = process.cpuUsage(), stallMs = 0, active = () => 0;
  const pulse = setInterval(() => {
    const now = performance.now(), gap = now - seen - 50, used = process.cpuUsage(cpu); cpu = process.cpuUsage(); seen = now;
    stallMs = Math.max(stallMs, gap);
    // Little CPU used in the gap = the host starved this process; about the whole gap or more = something here held the loop.
    if (gap >= policy.stallLogMs) debug.log('fleet.residence', 'stall', { id: who.id, ms: Math.round(gap), cpuMs: Math.round((used.user + used.system) / 1000), active: active(), load: Number(loadavg()[0]!.toFixed(1)) }, { level: 'warn' });
  }, 50);
  try {
    const door = await openResidenceDoor({ who, path: input.path ?? residenceSocket(who.stateRoot, who.build), seats: () => policy.seats, driver: input.driver,
      brainRefusal: input.brainRefusal, inAccount: input.inAccount });
    active = () => door.active();
    debug.log('fleet.residence', 'opened', { id: who.id, build: who.build, seats: policy.seats });
    input.onOpen?.(who.id);
    let busyAt = Date.now(), closing: string | null = null, open = true;
    void door.empty.then(() => { open = false; });
    while (open) {
      await Promise.race([door.empty, new Promise(resolve => setTimeout(resolve, input.beatMs ?? policy.heartbeatSec * 1000))]);
      store.touchWorkerLoad(who.id, door.active());
      const rssMb = (input.rssMb ?? (() => process.memoryUsage().rss / 1048576))();
      debug.log('fleet.residence', 'beat', { id: who.id, active: door.active(), served: door.served(), rssMb: Math.round(rssMb), stallMs: Math.round(stallMs) });
      stallMs = 0;
      expireResidences(store, policy.ttlSec, Date.now(), who.id);
      if (door.active() > 0) busyAt = Date.now();
      closing ??= residenceHandover(policy, { rssMb, served: door.served(), idleMs: Date.now() - busyAt,
        build: input.currentBuild(), bootBuild: who.build, asked: input.signal?.aborted === true });
      if (closing && why !== closing) { why = closing; debug.log('fleet.residence', 'handover', { id: who.id, why, active: door.active() }); door.drain(); }
    }
    return why;
  } catch (error) {
    if (error instanceof Error && error.message === RESIDENCE_OPEN) return why = error.message; // another starter won
    throw error;
  } finally { clearInterval(pulse); store.setActualState(who.id, 'done'); store.deleteWorker(who.id); debug.log('fleet.residence', 'closed', { id: who.id, why }); }
}

/** The lost body's folder is still here: name its last files as the goal's checkpoint, then tell the next body to start there. */
export function rescueBody(input: FleetSpawnInput, ref: string, workspaceDir: string | undefined, p: { readonly refPrefix: string; readonly preface: string }): { next: FleetSpawnInput; bury(): void } {
  const goal = input.params?.goalId, repo = input.params?.repo;
  if (typeof goal !== 'string' || typeof repo !== 'string') return { next: input, bury() {} };
  const run = (cwd: string, args: readonly string[], env: Record<string, string> = {}): string =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, env: { ...process.env, ...env } }).trim();
  const folder = workspaceDir && /^[\w-]+$/.test(ref) ? join(repo, workspaceDir, ref) : null, name = `${p.refPrefix}${goal}`;
  let safe = false, next = input;
  try {
    if (folder && existsSync(join(folder, '.git'))) {
      const baseSha = run(folder, ['merge-base', 'HEAD', 'refs/remotes/origin/main']), tmp = mkdtempSync(join(tmpdir(), 'elanous-rescue-'));
      try { safe = !/^checkpoint (failed|refused)/.test(snapshotCheckpoint({ goalId: goal, baseSha, reason: 'residence lost', refPrefix: p.refPrefix, git: (args, env) => run(folder, args, env), tmpIndex: join(tmp, 'index') }).line); }
      finally { rmSync(tmp, { recursive: true, force: true }); }
      const head = run(repo, ['rev-parse', '--verify', name]);
      const text = p.preface.trim().replaceAll('{reason}', 'residence lost').replaceAll('{head}', head).replaceAll('{ref}', name).replaceAll('{base}', baseSha);
      next = { ...input, goal: `${text}\n\n${input.goal ?? ''}` };
    }
  } catch (error) { debug.log('fleet.residence', 'rescue-incomplete', { goal, ref, error: String(error).slice(0, 200) }); }
  return { next, bury() {
    if (!safe) return; // its work is nowhere else yet: the folder stays for the workspace collector
    try { run(repo, ['worktree', 'remove', '--force', folder!]); } catch (error) { debug.log('fleet.residence', 'bury-failed', { goal, folder, error: String(error).slice(0, 200) }); }
  } };
}

/** Goals running in this host's residences now. A host with any is at work, whatever its queue says. */
export function residenceLoad(store: Pick<WorkerRegistryStore, 'listWorkers'>, ttlSec: number, now: number): { active: number; residences: number } {
  const live = store.listWorkers().filter(row => row.id.startsWith(rowPrefix) && now - Date.parse(row.updatedAt) <= ttlSec * 1000);
  return { residences: live.length, active: live.reduce((sum, row) => sum + (Number((JSON.parse(row.capabilitiesJson ?? '{}') as { active?: number }).active) || 0), 0) };
}

/** The installed build this command line would start now. The `current` link moves on an update, so the path is read again each time. */
export function currentBuild(entry = process.argv[1] ?? ''): string { try { return realpathSync(entry); } catch { return entry; } }

/** Start the host's residence and wait until its door answers. Two starters race for one path; the loser leaves by itself. */
export async function ensureResidence(input: { readonly path: string; readonly argv: readonly string[]; readonly stateRoot: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number }): Promise<boolean> {
  if (await probeResidence(input.path)) return true;
  const dir = join(input.stateRoot, 'residence');
  mkdirSync(dir, { recursive: true });
  const log = openSync(join(dir, 'residence.log'), 'a', 0o600);
  // A residence serves every account and brain, so none of the first batch's choices become its own.
  const { ELANOUS_CODEX_ACCOUNT: _a, ELANOUS_LLM_MODEL: _m, ELANOUS_LLM_PROVIDER: _p, FLEET_BATCH_WORK: _w, ELANOUS_CAPSULE_SHIP: _s, ...env } = input.env;
  try { spawn(input.argv[0]!, input.argv.slice(1), { cwd: input.stateRoot, env, detached: true, stdio: ['ignore', log, log] }).on('error', () => undefined).unref(); }
  finally { closeSync(log); }
  for (const until = Date.now() + input.timeoutMs; Date.now() < until;) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (await probeResidence(input.path)) return true;
  }
  return false;
}

/** The driver `eln fleet batch --kind subagent` uses: the host's residence, or the batch's own body when residences are off. */
export function residenceDriver(input: {
  readonly own: FleetDriver; readonly identity: Pick<ResidenceRun, 'universe' | 'stateRoot'>; readonly policy: ResidencePolicy; readonly build: string;
  readonly ensure: (path: string) => Promise<boolean>; readonly checkpoint: { readonly refPrefix: string; readonly preface: string };
  readonly env: NodeJS.ProcessEnv;
  /** A model name → the two brain names a body reads (model, provider). */
  readonly brainOf?: (model: string) => Readonly<Record<string, string>> | null;
}): FleetDriver {
  if (input.policy.seats === 0) return input.own;
  const path = residenceSocket(input.identity.stateRoot, input.build);
  const env = Object.fromEntries(Object.entries(input.env).filter((e): e is [string, string] => typeof e[1] === 'string'));
  const driver = createResidenceClientDriver({ path, ensure: () => input.ensure(path), own: input.own, identity: input.identity, env: () => env, codexAccount: input.env.ELANOUS_CODEX_ACCOUNT?.trim() || undefined,
    rescue: (goal, ref, policy) => rescueBody(goal, ref, policy?.drivers['child-harness']?.workspaceDir ?? undefined, input.checkpoint), maxMoves: 2 });
  // A body in the batch's own process reads its brain from that process. A residence serves many batches, so the name travels with the goal.
  const model = env.ELANOUS_LLM_MODEL?.trim();
  const asked = model ? { ELANOUS_LLM_MODEL: model, ...(env.ELANOUS_LLM_PROVIDER?.trim() ? { ELANOUS_LLM_PROVIDER: env.ELANOUS_LLM_PROVIDER } : input.brainOf?.(model) ?? {}) } : null;
  return { ...driver, spawn: (goal, ...rest) => driver.spawn(asked && !goal.params?.brainEnv ? { ...goal, params: { ...goal.params, brainEnv: asked } } : goal, ...rest) };
}
