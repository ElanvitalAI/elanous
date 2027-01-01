// SUBAGENT-RELAY-LIVE: the relay ports of a code subagent. S: its context is compacted in place, so the body goes on, but each compaction
// leaves it with less of what it knew. Q: how does a fresh subagent take over without two of them ever writing the same folder?
// A: one leg at a time in the same workspace. The old leg's tools are closed first, then its model and every tool call must have ended and
// no process may be left standing in the folder. Only then does the next leg start, with a baton: the goal, the notes and the files so far.
// Observation: subagent.relay events and the relay receipt. Decision: subagent-relay.yaml thresholds. Recovery: anything uncertain ends the
// body as unfinished, so its files are saved and the goal goes on elsewhere; a second leg is never started on a guess.
import { spawnSync } from 'node:child_process';
import { readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { AgentRegistry } from '../agent/registry.js';
import { subagentContextState } from '../agent/context.js';
import type { AgentSpawnOpts } from '../agent/types.js';
import { debug } from '../debug/log.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { agentRegistrySubagentPort, type SubagentPort, type SubagentRun } from './fleet-subagent.js';
import type { SubagentCheckpoint } from './subagent-checkpoint.js';
import type { RelayPorts } from './subagent-relay.js';

/** Processes of this host whose working directory is inside `root`, or null when the host cannot be asked. */
export function processesInside(root: string, platform: NodeJS.Platform = process.platform): number[] | null {
  const real = realpathSync(root), inside = (cwd: string) => cwd === real || cwd.startsWith(real + sep);
  if (platform === 'linux') {
    try {
      return readdirSync('/proc').filter(p => /^\d+$/.test(p)).flatMap(p => {
        try { return inside(readlinkSync(`/proc/${p}/cwd`)) ? [Number(p)] : []; } catch { return []; } // ended, or another user's
      });
    } catch { return null; }
  }
  const r = spawnSync('/usr/sbin/lsof', ['-a', '-u', String(process.getuid?.() ?? ''), '-d', 'cwd', '-Fpn'], { encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
  if (r.error || !r.stdout) return null;
  let pid = 0;
  return r.stdout.split('\n').flatMap(l => { if (l[0] === 'p') pid = Number(l.slice(1)); return l[0] === 'n' && inside(l.slice(1)) ? [pid] : []; });
}

type Options = Omit<AgentSpawnOpts, 'prompt' | 'label'>;
interface Leg { closed: boolean; readonly abort: AbortController; readonly calls: Set<Promise<unknown>> }
export interface LiveRelay {
  readonly port: SubagentPort;
  /** The agent that works now: the relay keeps one id for the fleet, the registry has one per leg. */
  current(): string;
  /** True once max_legs escalation has launched the heavier child-harness successor. */
  escalated(): boolean;
}

export interface LiveRelayInput {
  readonly registry: AgentRegistry;
  /** The options of one leg; its tools must stop on this signal. */
  readonly options: (signal: AbortSignal) => Options;
  readonly goal: string;
  readonly cell: string;
  readonly workspace: string;
  readonly base: string;
  readonly stateRoot: string;
  readonly git: (args: readonly string[]) => string;
  readonly processes?: (root: string) => number[] | null;
  readonly wait?: (ms: number) => Promise<void>;
  readonly escalate?: (baton: SubagentCheckpoint, reason: string, signal: AbortSignal) => SubagentRun;
}

export function relayHandoverPrompt(
  baton: SubagentCheckpoint,
  reason: string,
  workspace: string,
  successor: 'subagent' | 'child-harness' = 'subagent',
): string {
  const intro = successor === 'child-harness'
    ? `You take over this work as a child-harness successor after subagent handovers reached the limit (${reason}). Its files are already in ${workspace}; do not start over and do not revert them.`
    : `You take over this work from an earlier subagent that stopped (${reason}). Its files are already in ${workspace}; do not start over and do not revert them.`;
  return [
    baton.goal,
    intro,
    `Files changed so far: ${baton.files.join(', ') || 'none'}. Read \`git diff ${baton.base}\` first.`,
    `Its plan: ${baton.plan.remaining.join(' ')}`,
    ...baton.decisions.map(d => `Its decisions: ${d.decision}`),
    ...baton.questions,
  ].join('\n\n');
}

/** HQ decides (subagent-relay.yaml#live) and tells the body at launch: a pad has no copy of the ledger. */
export const RELAY_ENV = 'ELANOUS_CAPSULE_RELAY';
export const relayLaunchEnv = (): Record<string, string> => opsNumber('subagent-relay.yaml#live') === 1 ? { [RELAY_ENV]: '1' } : {};

export function liveRelay(input: LiveRelayInput): LiveRelay {
  const { registry } = input, legs = new Map<string, Leg>(), runs = new Map<string, SubagentRun>(), look = new Map<string, () => void>();
  const aborts = new Map<string, () => boolean>();
  const wait = input.wait ?? (ms => new Promise<void>(r => { setTimeout(r, ms); }));
  const processes = input.processes ?? processesInside;
  let current = '', hasEscalated = false;
  const ours = (pids: readonly number[]): Set<number> => {
    const r = spawnSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
    const parent = new Map((r.stdout ?? '').split('\n').map(l => l.trim().split(/\s+/).map(Number) as [number, number]));
    return new Set(pids.filter(pid => { for (let p: number | undefined = pid, i = 0; p && i < 64; p = parent.get(p), i++) if (p === process.pid) return true; return false; }));
  };
  const spawn = (goal: string): SubagentRun => {
    const leg: Leg = { closed: false, abort: new AbortController(), calls: new Set() }, base = input.options(leg.abort.signal);
    let own = ''; // looked at after each of its tool calls: compaction happens between them
    const port = agentRegistrySubagentPort(registry, { ...base, async dispatchTool(name, args) {
      if (leg.closed) return { ok: false, error: 'this subagent has handed its work over' };
      const call = Promise.resolve(base.dispatchTool!(name, args));
      leg.calls.add(call);
      try { return await call; } finally { leg.calls.delete(call); if (!leg.closed) look.get(own)?.(); }
    } });
    const run = port.spawn({ goal, label: input.cell, owner: 'fleet' });
    own = current = run.id; legs.set(run.id, leg); runs.set(run.id, run);
    return run;
  };
  const stopped = async (id: string): Promise<void> => {
    const leg = legs.get(id)!, deadline = Date.now() + opsNumber('subagent-relay.yaml#stop_wait_sec') * 1000;
    const settled = Promise.allSettled([runs.get(id)!.done, ...leg.calls]).then(() => true);
    // The clock is cleared once the leg has ended: a finished body must not keep its process open for the rest of the wait.
    let clock: ReturnType<typeof setTimeout> | undefined;
    const late = input.wait ? input.wait(deadline - Date.now()).then(() => false) : new Promise<boolean>(r => { clock = setTimeout(() => r(false), deadline - Date.now()); });
    const ended = await Promise.race([settled, late]).finally(() => clearTimeout(clock));
    if (!ended) throw new Error('the old subagent or one of its tools is still running');
    for (let signal: NodeJS.Signals = 'SIGTERM'; ; signal = 'SIGKILL') {
      const seen = processes(input.workspace), left = seen?.filter(pid => pid !== process.pid);
      if (!left) throw new Error('cannot tell whether a process is still working in the folder');
      if (!left.length) return;
      if (Date.now() >= deadline) throw new Error(`${left.length} process(es) are still working in the folder`);
      // Only what this process started is ended: anything else in the folder may be a person or another tool, so no new leg starts beside it.
      const mine = ours(left);
      if (mine.size < left.length) throw new Error(`${left.length - mine.size} process(es) this body did not start stand in the folder`);
      for (const pid of mine) try { process.kill(pid, signal); } catch { /* it ended by itself */ }
      await wait(500);
    }
  };
  const files = (): string[] => [...new Set([...input.git(['diff', '--name-only', input.base]).split('\n'), ...input.git(['ls-files', '--others', '--exclude-standard']).split('\n')].filter(Boolean))].sort();
  const relay: RelayPorts = {
    root: input.stateRoot,
    watch(id, observe) {
      look.set(id, () => { const state = subagentContextState(registry.get(id)?.messages ?? []); if (state) void observe({ compactions: state.compactions }); });
      return () => { look.delete(id); };
    },
    async freeze(id) { const leg = legs.get(id)!; leg.closed = true; leg.abort.abort(); registry.abort(id); await stopped(id); },
    async capture(id): Promise<SubagentCheckpoint> {
      const task = registry.get(id), notes = subagentContextState(task?.messages ?? []), changed = files();
      return { schema: 'subagent-checkpoint@1', cell: input.cell, goal: input.goal, acceptance: ['the goal text decides'], definition: 'fleet-subagent', base: input.base,
        workspace: input.workspace, branch: input.git(['rev-parse', '--abbrev-ref', 'HEAD']).trim() || 'HEAD', savedAt: Date.now(),
        plan: { done: [], remaining: [notes?.plan ?? 'not recorded'] }, decisions: notes ? [{ decision: notes.decisions, why: 'recorded by the previous subagent' }] : [],
        files: changed, snapshot: { patch: input.git(['diff', input.base]) }, tests: [], questions: notes ? [`Tests so far: ${notes.tests}`] : [],
        history: [{ brain: task?.answeredBy?.at(-1)?.model ?? 'unknown', body: id }] };
    },
    lastCheckpoint: () => join(input.stateRoot, 'subagent-relay', 'none'),
    park: stopped,
    // The folder is the same one, so the files are already there: they must be exactly the ones the baton names.
    async restore(baton) {
      if (JSON.stringify(files()) !== JSON.stringify(baton.files) || input.git(['diff', input.base]) !== baton.snapshot.patch) throw new Error('the folder changed after the old subagent stopped');
    },
    start(baton, reason) {
      debug.log('subagent.relay', 'handed-over', { cell: input.cell, reason, from: baton.history.at(-1)?.body, files: baton.files.length });
      return spawn(relayHandoverPrompt(baton, reason, input.workspace, 'subagent'));
    },
    escalate(baton, reason) {
      if (!input.escalate) throw new Error(`handed over too often (${reason}); a heavier body should continue`);
      debug.log('subagent.relay', 'escalated', { cell: input.cell, reason, from: baton.history.at(-1)?.body, files: baton.files.length });
      const controller = new AbortController();
      const run = input.escalate(baton, reason, controller.signal);
      hasEscalated = true;
      current = run.id;
      aborts.set(run.id, () => { controller.abort(); return true; });
      return run;
    },
  };
  return { port: { relay, spawn: ({ goal }) => spawn(goal), abort: id => aborts.get(id)?.() ?? registry.abort(id),
    steer: (id, text, from) => {
      if (aborts.has(id)) throw new Error('Escalated child-harness body cannot be steered inline');
      return agentRegistrySubagentPort(registry, input.options(new AbortController().signal)).steer(id, text, from);
    } },
    current: () => current, escalated: () => hasEscalated };
}
