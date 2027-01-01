// ORPHAN-SIM-PROCESS-GROUP (대표 12-10 19:3x «고아 시뮬 프로세스 275개 재발 금지»)
// S: 12-10 msb1 held 275 orphan scene sidecars (ppid 1 · 20 Hz · 6 h · load 80~160): a scene spawned detached children
//    and reaped them in its own `finally` — the simkit runner was killed mid-scene, the finally never ran.
// C: detached children escape the runner's process group, so killing the runner (timeout · SIGTERM · SIGKILL) never
//    reaches them; only the code that spawned them knew their pids.
// A: one door for a scene's detached child — `spawnSceneChild` (or `registerSceneChild` for a pid spawned elsewhere):
//    each child is its own process group (setsid) and is registered in a per-runner ledger dir. The kernel reaps every
//    registered group when the scene ends (any outcome), and a leash process per runner reaps them when the runner dies
//    by any means (SIGKILL included) — no dependence on the scene's `finally`. A later runner also reaps groups left by
//    a dead runner whose leash failed.
// 세 얼굴: 관측 = recorder `kernel.scene-children-reaped` ⊕ ledger dir `<tmp>/elanous-sim-children/<runner pid>/<pgid>` ·
//          판단 근거 = registered pgid (never a name match) · 수복과 인계 = SIGTERM group → 2 s → SIGKILL group;
//          anything still missed is GUARDIAN-ORPHAN-SWEEP's (ppid 1 · sim path · age) job.
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SCENE_CHILD_ROOT_ENV = 'ELANOUS_SIM_CHILD_REGISTRY';
const root = (): string => process.env[SCENE_CHILD_ROOT_ENV]?.trim() || join(tmpdir(), 'elanous-sim-children');
const runnerDir = (pid = process.pid): string => join(root(), String(pid));

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const groupAlive = (pgid: number): boolean => { try { process.kill(-pgid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const killGroup = (pgid: number, sig: NodeJS.Signals): void => { try { process.kill(-pgid, sig); } catch { /* gone */ } };
const pause = (ms: number): void => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* noop */ } };

let scene = '';
let leashStarted = false;

/** The leash: a tiny detached shell that waits for this runner to die, then reaps every group still registered. */
function ensureLeash(): void {
  if (leashStarted || process.platform === 'win32') return;
  leashStarted = true;
  const dir = runnerDir();
  const script = [
    `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done`,
    `[ -d '${dir}' ] || exit 0`,
    `for f in '${dir}'/*; do [ -e "$f" ] && kill -TERM -"$(basename "$f")" 2>/dev/null; done`,
    'sleep 2',
    `for f in '${dir}'/*; do [ -e "$f" ] && kill -KILL -"$(basename "$f")" 2>/dev/null; rm -f "$f"; done`,
    `rmdir '${dir}' 2>/dev/null; exit 0`,
  ].join('\n');
  try {
    const leash = spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' });
    leash.unref();
  } catch { leashStarted = false; }
}

/** Reap every group a dead runner left registered (its leash failed or was killed with it). Returns reaped pgids. */
export function reapDeadRunners(): number[] {
  const reaped: number[] = [];
  let runners: string[] = [];
  try { runners = readdirSync(root()); } catch { return reaped; }
  for (const name of runners) {
    const owner = Number(name);
    if (!Number.isInteger(owner) || owner <= 1 || owner === process.pid || alive(owner)) continue;
    const dir = join(root(), name);
    let groups: string[] = [];
    try { groups = readdirSync(dir); } catch { continue; }
    const pgids = groups.map(Number).filter((n) => Number.isInteger(n) && n > 1);
    reaped.push(...reapGroups(pgids));
    rmSync(dir, { recursive: true, force: true });
  }
  return reaped;
}

function reapGroups(pgids: readonly number[]): number[] {
  const live = pgids.filter(groupAlive);
  for (const g of live) killGroup(g, 'SIGTERM');
  const end = Date.now() + 2_000;
  while (Date.now() < end && live.some(groupAlive)) pause(50);
  for (const g of live) if (groupAlive(g)) killGroup(g, 'SIGKILL');
  return live;
}

/** Called by the kernel before a scene runs: names the scene for the ledger and reaps what dead runners left. */
export function beginSceneChildren(sceneId: string): number[] {
  scene = sceneId;
  return reapDeadRunners();
}

/** Register a detached child spawned elsewhere (it must be its own group leader: `detached: true`). */
export function registerSceneChild(pid: number | undefined, note = ''): void {
  if (!pid || pid <= 1) return;
  const dir = runnerDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, String(pid)), JSON.stringify({ pgid: pid, scene, note, at: new Date().toISOString() }));
  ensureLeash();
}

/** The one door for a scene's detached child: own process group · registered · reaped with the scene or its runner. */
export function spawnSceneChild(command: string, args: readonly string[], options: SpawnOptions = {}): ChildProcess {
  const child = spawn(command, [...args], { ...options, detached: true });
  registerSceneChild(child.pid, command);
  return child;
}

/** Reap every group this runner registered (the kernel calls it when a scene ends, whatever the outcome). */
export function reapSceneChildren(): number[] {
  const dir = runnerDir();
  if (!existsSync(dir)) return [];
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return []; }
  const reaped = reapGroups(names.map(Number).filter((n) => Number.isInteger(n) && n > 1));
  for (const n of names) rmSync(join(dir, n), { force: true });
  return reaped;
}

/** Live programs whose state folder is `folder` or lies in it, whoever started them (own programs only: others do not show their environment). */
export function programsWithStateIn(folder: string): number[] {
  const inside = (dir: string | undefined): boolean => dir === folder || dir?.startsWith(`${folder}/`) === true;
  const key = 'ELANOUS_STATE_DIR=';
  if (process.platform === 'linux') return readdirSync('/proc').filter(n => /^\d+$/u.test(n) && Number(n) !== process.pid).filter(n => {
    try { return inside(readFileSync(`/proc/${n}/environ`, 'utf8').split('\0').find(v => v.startsWith(key))?.slice(key.length)); } catch { return false; }
  }).map(Number);
  const ps = spawnSync('ps', ['-axww', '-E', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 256 * 2 ** 20 });
  if (ps.status !== 0) throw new Error('the running programs could not be read');
  return ps.stdout.split('\n').filter(l => l.includes(` ${key}${folder}/`) || l.includes(` ${key}${folder} `) || l.endsWith(` ${key}${folder}`))
    .map(l => Number(l.trim().split(/\s/u)[0])).filter(pid => pid !== process.pid);
}

/** End every program whose state folder lies in `folder`, for a scene that forgot what it started. One that brings up another is looked at again. */
export function endProgramsWithStateIn(folder: string): number {
  const ended = new Set<number>();
  const signal = (pids: readonly number[], sig: NodeJS.Signals): void => { for (const pid of pids) { ended.add(pid); try { process.kill(pid, sig); } catch { /* gone */ } } };
  let left = programsWithStateIn(folder);
  signal(left, 'SIGTERM');
  const end = Date.now() + 2_000; // not-policy: the grace of reapGroups above
  while (left.length > 0 && Date.now() < end) { pause(50); left = programsWithStateIn(folder); }
  for (let i = 0; left.length > 0 && i < 20; i++) { signal(left, 'SIGKILL'); pause(50); left = programsWithStateIn(folder); } // not-policy: one second of looking again
  if (left.length > 0) throw new Error(`${left.length} program(s) of the scene could not be ended`);
  return ended.size;
}
