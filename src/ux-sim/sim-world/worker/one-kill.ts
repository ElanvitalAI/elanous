// SIM-WORLD worker · ONE-KILL-* (WORKER-UNIFY §2-3): the one process-tree terminate (terminateTree) every child killer
// uses — file-engine · shell-primitive · plugin shell-hook · MCP dispose · agent-mission — with its grace from
// graphs/policies/process-terminate.yaml.
//
// Real processes (/bin/sh) for the POSIX scenes; the Windows scene drives the win32 branch through its seams (platform ·
// taskkill) because this host is not Windows. Every scene cleans up its own exact pids (never a pattern).
import { execFileSync, spawn } from 'node:child_process';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { registerSceneChild } from '../scene-children.js';
import {
  parseProcessTerminatePolicy, readProcessTerminatePolicy, terminateGraceMs, terminateTree,
} from '../../../shell-primitive/terminate-tree.js';
import { terminateMissionProcessTree } from '../../../agent-mission/driver.js';

type Outcome = SimWorldScenarioOutcome;
const fail = (reason: string, diff: string): Outcome => ({ ok: false, reason, diff });

const running = (pid: number): boolean => {
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return state.length > 0 && !state.startsWith('Z');
  } catch { return false; }
};
const childrenOf = (pid: number): number[] => execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).split('\n')
  .map((line) => line.trim().split(/\s+/).map(Number)).filter(([, ppid]) => ppid === pid).map(([id]) => id!);
const reap = (pids: readonly number[]): void => { for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } };
const waitFor = async (check: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await Bun.sleep(20); }
  return check();
};
/** The scenes use the policy's own short site grace (plugin-hook) so they stay quick; ONE-KILL-POLICY checks the file. */
const GRACE = terminateGraceMs('plugin-hook');

/** A child that traps SIGTERM is SIGKILLed after the grace — not before, and the result says it escalated. */
async function ignoresTerm(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const child = spawn('/bin/sh', ['-c', `trap '' TERM; echo ready-${ctx.seed}; while :; do sleep 1; done`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  registerSceneChild(child.pid, 'one-kill ignoresTerm');
  const pid = child.pid!;
  try {
    await new Promise<void>((r) => child.stdout!.once('data', () => r()));
    const started = Date.now();
    const result = await terminateTree(child, { group: true, graceMs: GRACE });
    const took = Date.now() - started;
    if (!result.terminated || !result.escalated) return fail('TERM-ignoring child not escalated', JSON.stringify(result));
    if (took < GRACE) return fail('SIGKILL before the grace', `${took}ms < ${GRACE}ms`);
    if (await waitFor(() => !running(pid), 1_000) === false) return fail('child still running', String(pid));
    return { ok: true };
  } finally { reap([pid]); }
}

/** A grandchild that outlives its parent (parent exits on TERM, child traps it) — reached by the snapshot tree. */
async function grandchildSurvives(ctx: SimWorldScenarioContext): Promise<Outcome> {
  // Not a group leader (plain spawn): only the descendants snapshot can reach the grandchild.
  const child = spawn('/bin/sh', ['-c', "/bin/sh -c 'trap \"\" TERM; while :; do sleep 1; done' & wait"], { stdio: 'ignore' });
  const root = child.pid!;
  let kids: number[] = [];
  try {
    await waitFor(() => (kids = childrenOf(root)).length >= 1, 2_000);
    if (kids.length === 0) return fail('fixture grandchild never started', String(root));
    const viaMission = ctx.seed % 2 === 0;
    const pids = viaMission
      ? await terminateMissionProcessTree(root)
      : (await terminateTree({ pid: root }, { group: false, descendants: true, graceMs: GRACE })).pids ?? [];
    if (!kids.every((k) => pids.includes(k)) || pids.at(-1) !== root) return fail('tree snapshot missed a descendant', `${pids} vs kids ${kids}`);
    const gone = await waitFor(() => !running(root) && kids.every((k) => !running(k)), 3_000);
    if (!gone) return fail('grandchild survived the tree kill', JSON.stringify({ root: running(root), kids: kids.map(running) }));
    return { ok: true };
  } finally { reap([...kids, root]); }
}

/** An already-dead pid (and a pid-less fake) → no throw; a dead pid is «terminated» without escalation. */
async function alreadyDead(): Promise<Outcome> {
  const child = spawn('/bin/sh', ['-c', 'exit 0'], { stdio: 'ignore' });
  await new Promise<void>((r) => child.once('exit', () => r()));
  const pid = child.pid!;
  await waitFor(() => !running(pid), 1_000);
  const dead = await terminateTree({ pid }, { group: false, descendants: true, graceMs: GRACE });
  if (!dead.terminated || dead.escalated || dead.errors.length > 0) return fail('dead pid not a clean success', JSON.stringify(dead));
  const deadGroup = await terminateTree({ pid }, { group: true, graceMs: GRACE });
  if (!deadGroup.terminated) return fail('dead group not a clean success', JSON.stringify(deadGroup));
  const unsafe = await terminateTree({ pid: 1 }, { group: false, graceMs: GRACE }); // pid 1 is never signalled
  if (unsafe.terminated || !unsafe.errors.some((e) => e.includes('no usable pid'))) return fail('pid 1 was treated as a target', JSON.stringify(unsafe));
  return { ok: true };
}

/** Windows: one `taskkill /T /F` while the parent anchors the tree; no taskkill on PATH → child.kill on the root
 *  (SIGTERM → grace → SIGKILL, or straight SIGKILL when asked); never throws. */
async function windowsPath(): Promise<Outcome> {
  const calls: string[] = [];
  const slept: number[] = [];
  const withTaskkill = await terminateTree({ pid: 4321 }, {
    group: true, platform: 'win32', graceMs: 300, sleep: async (ms) => { slept.push(ms); },
    taskkill: (pid, force) => { calls.push(`${pid}${force ? '/F' : ''}`); return { ok: true }; },
  });
  if (calls.join(',') !== '4321/F' || slept.length !== 0 || !withTaskkill.escalated || withTaskkill.pids?.join(',') !== '4321')
    return fail('taskkill tree path wrong', JSON.stringify({ calls, slept, withTaskkill }));
  const kills: string[] = [];
  const noTaskkill = await terminateTree({ pid: 4321, kill: (sig) => { kills.push(String(sig)); return true; } }, {
    group: true, platform: 'win32', graceMs: 10, sleep: async () => {}, taskkill: () => ({ ok: false, missing: true }),
  });
  if (kills.join(',') !== 'SIGTERM,SIGKILL' || noTaskkill.terminated) return fail('no-taskkill fallback wrong', JSON.stringify({ kills, noTaskkill }));
  const killsNow: string[] = [];
  await terminateTree({ pid: 77, kill: (sig) => { killsNow.push(String(sig)); return true; } }, { group: false, platform: 'win32',
    firstSignal: 'SIGKILL', sleep: async () => {}, taskkill: () => ({ ok: false, missing: true }) });
  if (killsNow.join(',') !== 'SIGKILL') return fail('SIGKILL-first without taskkill did not fall back to child.kill', killsNow.join(','));
  const failing = await terminateTree({ pid: 78 }, { group: false, platform: 'win32', taskkill: () => ({ ok: false, error: 'exit 1' }) });
  if (!failing.errors.some((e) => e.includes('exit 1'))) return fail('taskkill failure not reported', JSON.stringify(failing));
  return { ok: true };
}

/** The grace comes from the policy YAML (sites override · bad values fall back). */
async function policyGrace(): Promise<Outcome> {
  const live = readProcessTerminatePolicy();
  if (terminateGraceMs() !== live.graceMs || terminateGraceMs('plugin-hook') !== live.sites['plugin-hook'] || terminateGraceMs('no-such-site') !== live.graceMs)
    return fail('site grace not read from the policy', JSON.stringify(live));
  const parsed = parseProcessTerminatePolicy('grace_ms: 900\nkill_wait_ms: -1\nsites: { a: 10, b: nope }\n');
  if (parsed.graceMs !== 900 || parsed.killWaitMs !== 1_000 || parsed.sites.a !== 10 || 'b' in parsed.sites)
    return fail('policy parse clamps wrong', JSON.stringify(parsed));
  if (parseProcessTerminatePolicy('').graceMs !== 2_000) return fail('empty policy fallback wrong', '');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ONE-KILL-IGNORES-TERM', title: 'a child that ignores SIGTERM is SIGKILLed after the grace', run: ignoresTerm },
  { id: 'ONE-KILL-GRANDCHILD', title: 'a grandchild that outlives its parent is reached by the snapshot tree (terminateTree · agent-mission adapter)', run: grandchildSurvives },
  { id: 'ONE-KILL-ALREADY-DEAD', title: 'an already-dead pid is a clean success; pid 1 is never signalled', run: async () => alreadyDead() },
  { id: 'ONE-KILL-WINDOWS', title: 'Windows: one taskkill /T /F; no taskkill → child.kill on the root', run: async () => windowsPath() },
  { id: 'ONE-KILL-POLICY', title: 'grace from graphs/policies/process-terminate.yaml (site override · fallback)', run: async () => policyGrace() },
];
