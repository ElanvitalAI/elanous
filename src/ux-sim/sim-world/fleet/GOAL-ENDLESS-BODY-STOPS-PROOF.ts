// ENDLESS-BODY-STOPS: with no limit on tool use, a body that never finishes and always gets something new is ended by the limits that are left.
// Real: the subagent registry and its fleet port, the worker fleet, the goal batch, the pool with its memory limit. Synthetic: the brain, the clock, host facts.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createFleetPool, type BodyFact, type PoolEvent } from '../../../worker/fleet-pool.js';
import { agentRegistrySubagentPort, createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { liveSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const BODY_MIN = 240, MINUTE = 60_000; // 출처: #50862 body_wall_min, the value HQ will set
const tick = () => new Promise<void>(done => setImmediate(done));
const same = (got: unknown, want: unknown): SimWorldScenarioOutcome => JSON.stringify(got) === JSON.stringify(want) ? { ok: true }
  : simWorldFailure('the body was not ended as it should be', JSON.stringify({ got, want }));

/** This scene brings its own brain. A simulated run, or a test before this one in the same process, may have switched every brain to the common fake. */
const FAKE = ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE'] as const;
export async function ownBrain<T>(run: () => Promise<T>): Promise<T> {
  const before = FAKE.map(key => process.env[key]);
  for (const key of FAKE) delete process.env[key];
  try { return await run(); } finally { FAKE.forEach((key, i) => { if (before[i] !== undefined) process.env[key] = before[i]; }); }
}

/** Bodies whose brain asks for a new thing for ever. A goal that starts with «short» answers after three tools. */
function bodies(tool: (goal: string, n: number, signal?: AbortSignal) => Promise<string> = async (_g, n) => { await tick(); return `result ${n}`; }, refuse = Infinity) {
  const calls = new Map<string, number>();
  let model = 0;
  const provider: LLMProvider = { name: 'zai', defaultModel: 'sim-model', available: () => true,
    async *streamChat(messages) {
      if (++model > refuse) throw new Error('429 usage limit reached for this account');
      const goal = /\b(short|endless)-\d+/.exec(JSON.stringify(messages))?.[0] ?? '?', n = calls.get(goal) ?? 0;
      yield (goal.startsWith('short') && n >= 3 ? { type: 'text', delta: 'answer: read three files' }
        : { type: 'tool_call', id: `${goal}-${n}`, name: 'Bash', args: { command: `step ${goal} ${n}` } }) as LLMStreamEvent;
    }, async *chat() { /* unused */ } };
  const port = agentRegistrySubagentPort(new AgentRegistry(), {
    definition: { name: 'fleet-subagent', systemPrompt: 'Do the goal.', tools: ['Bash'] }, provider, maxTurns: Infinity,
    tools: [{ name: 'Bash', description: 'Bash', parameters: { type: 'object' as const } }],
    dispatchTool: async (_name, args, signal) => {
      const goal = String(args.command).split(' ')[1]!, n = (calls.get(goal) ?? 0) + 1;
      calls.set(goal, n);
      return tool(goal, n, signal);
    },
  });
  return { port, calls, models: () => model };
}

/** The goals in a real batch whose clock moves one minute at each look. */
async function batch(ids: readonly string[], port: ReturnType<typeof bodies>['port'], opts: { signal?: AbortSignal; ramMb?: number; minute?: (at: number) => void } = {}) {
  const store = new WorkerRegistryStore(':memory:');
  let at = 0;
  const ended: Record<string, number> = {};
  try {
    const result = await runFleetBatch({
      goals: ids.map(id => ({ id, goal: id })), kind: 'subagent', fleet: createWorkerFleet({ store, drivers: [createSubagentFleetDriver(port)] }),
      policy: { ...loadFleetBatchPolicy(), pollMs: MINUTE, goalTimeoutMin: BODY_MIN }, signal: opts.signal, spotHost: () => false,
      host: { hostname: 'synthetic', cpus: 8, load1: 0, freeRamMb: opts.ramMb ?? 16_384, totalRamMb: 32_768 }, // 출처: #50862 a common worker host
      now: () => at * MINUTE, sleep: async () => { await tick(); at += 1; opts.minute?.(at); },
      onProgress: line => { const m = /^\[(?!started)\w+\] (\S+)/.exec(line); if (m) ended[m[1]!] ??= at; },
    });
    return { states: Object.fromEntries(result.envelopes.map(e => [e.id, e.state])), text: result.envelopes.map(e => e.summary).join('\n'), slots: result.plan.slots.slots, ended };
  } finally { store.close(); }
}

/** Has the body really stopped? No tool call after its end. */
async function quiet(calls: Map<string, number>, id: string) {
  const n = calls.get(id);
  for (let i = 0; i < 50; i++) await tick();
  return n! > 0 && calls.get(id) === n;
}

/** The body HQ really launches, with the tools it really gets, in a real checkout. Only the model's words are synthetic. */
async function realCommand(root: string, name = 'Bash') {
  const previous = getTestStateRoot(), state = join(root, 'state'), repo = join(root, 'repo');
  const env: Record<string, string> = { ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM_RESPONSE: 'done',
    ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'wait for the log', name, args: { command: "sh -c 'echo $$ > command.pid; exec tail -f /dev/null'" } }) };
  const saved = Object.fromEntries([...Object.keys(env), 'ELANOUS_UNIVERSE_HEAD_SHA', 'ELANOUS_UNIVERSE_PATCH_HASH'].map(key => [key, process.env[key]]));
  delete process.env.ELANOUS_UNIVERSE_HEAD_SHA; delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  Object.assign(process.env, env); setTestStateRoot(state); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  writeFileSync(join(repo, 'a.txt'), 'a'); git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'base');
  git('init', '-q', '--bare', join(root, 'remote.git')); git('remote', 'add', 'origin', join(root, 'remote.git')); git('push', '-qu', 'origin', 'main');
  const store = new WorkerRegistryStore(':memory:'), stop = new AbortController();
  /** The command's own process, or null before it has said its number. Never 0 or less: a signal to those reaches a whole process group. */
  let seenPid: number | null = null;
  const pid = () => {
    if (seenPid !== null) return seenPid;
    const paths = git('worktree', 'list', '--porcelain').toString().split('\n').filter(line => line.startsWith('worktree ')).map(line => join(line.slice(9), 'command.pid'));
    for (const path of paths) {
      if (!existsSync(path)) continue;
      const n = Number(readFileSync(path, 'utf8'));
      if (Number.isSafeInteger(n) && n > 1) return seenPid = n;
    }
    return null;
  };
  const signal = (sig: 0 | 'SIGKILL') => { const at = pid(); if (at === null) return false; try { process.kill(at, sig); return true; } catch { return false; } };
  const alive = () => signal(0);
  let ran = false;
  try {
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'hung-command', repo }),
      universe: 'sim', stateRoot: state, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'hung', goal: 'Please wait for the log.', isolationTags: ['verb:make', 'kind:code'] }], kind: 'subagent', params: { repo, workdir }, owner: 'sim',
      signal: stop.signal, fleet: createWorkerFleet({ store, drivers: [await liveSubagentCapsuleFleetDriver()] }), host: { hostname: 'synthetic', totalRamMb: 16_384, freeRamMb: 16_384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
      sleep: async () => { await Bun.sleep(50); if (pid() !== null && !ran) { ran = alive(); stop.abort('stopped by a person'); } } });
    const left = alive();
    if (left) signal('SIGKILL');
    return { ran, left, state: result.envelopes[0]!.state, said: result.envelopes[0]!.summary };
  } finally {
    store.close(); setTestStateRoot(previous ?? null);
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

const scenes: readonly SimWorldScenario[] = [{
  id: 'GOAL-ENDLESS-BODY-STOPS-PROOF',
  title: 'A body that never finishes is ended when its time is up, and by a stop command before that',
  async run() {
    const a = bodies(), time = await batch(['endless-1'], a.port);
    const b = bodies(), stop = new AbortController();
    const command = await batch(['endless-1'], b.port, { signal: stop.signal, minute: at => { if (at === 5) stop.abort('stopped by a person'); } });
    return same([time.states, time.ended, await quiet(a.calls, 'endless-1'), command.states, command.ended, /stopped by a person/.test(command.text), await quiet(b.calls, 'endless-1')],
      [{ 'endless-1': 'timeout' }, { 'endless-1': BODY_MIN + 1 }, true, { 'endless-1': 'stopped' }, { 'endless-1': 5 }, true, true]);
  },
}, {
  id: 'GOAL-ENDLESS-BODY-STOPS-PROOF-HUNG-TOOL',
  title: 'A body stuck in a tool that never answers is ended by the stop command and by its time',
  async run() {
    // `heard` = the tool was told to stop, so a shell can kill its command; the tool itself never answers, not even then
    let heard = 0;
    const hung = () => bodies((_g, _n, signal) => new Promise(() => { signal?.addEventListener('abort', () => { heard += 1; }, { once: true }); }));
    const stop = new AbortController(), a = hung(), b = hung();
    const command = await batch(['endless-1'], a.port, { signal: stop.signal, minute: at => { if (at === 5) stop.abort('stopped by a person'); } });
    const time = await batch(['endless-1'], b.port);
    // a tool that does stop its command gets to finish that before the body ends (its folder is cleaned after)
    let cleaned = false;
    const c = bodies((_g, _n, signal) => new Promise((_done, fail) => signal?.addEventListener('abort', () => setTimeout(() => { cleaned = true; fail(new Error('killed')); }, 50), { once: true })));
    const quit = new AbortController();
    await batch(['endless-1'], c.port, { signal: quit.signal, minute: at => { if (at === 5) quit.abort('stopped by a person'); } });
    return same([cleaned, heard, command.states, command.ended, time.states, time.ended], [true, 2, { 'endless-1': 'stopped' }, { 'endless-1': 5 }, { 'endless-1': 'timeout' }, { 'endless-1': BODY_MIN + 1 }]);
  },
}, {
  id: 'GOAL-ENDLESS-BODY-STOPS-PROOF-REAL-COMMAND',
  title: 'Stopping a body ends the real command it is waiting for, and leaves no process behind',
  async run({ universeRoot }) {
    const { said, ...seen } = await realCommand(universeRoot);
    if (JSON.stringify(seen) !== JSON.stringify({ ran: true, left: false, state: 'stopped' })) return simWorldFailure('the command outlived its body', JSON.stringify({ ...seen, said }));
    // A body that ends before any command ran leaves no process to ask about: the scene says so, and signals nothing.
    const { said: _said, ...none } = await realCommand(join(universeRoot, 'none'), 'NoSuchTool');
    return same([none.ran, none.left], [false, false]);
  },
}, {
  id: 'GOAL-ENDLESS-BODY-STOPS-PROOF-ACCOUNT',
  title: 'When the account refuses more use, the body ends and says so',
  async run() {
    const a = bodies(undefined, 100), run = await batch(['endless-1'], a.port), asked = a.models();
    for (let i = 0; i < 50; i++) await tick();
    return same([run.states, /usage limit/.test(run.text), asked < 120, a.models() === asked], [{ 'endless-1': 'failed' }, true, true, true]);
  },
}, {
  id: 'GOAL-ENDLESS-BODY-STOPS-PROOF-MEMORY',
  title: 'An endless body that passes the memory limit is ended, and only then is its memory given to the next one',
  async run() {
    const a = bodies(), events: PoolEvent[] = [];
    let rssMb = 300;
    const pool = createFleetPool({ captain: 'sim', deliver() { /* the parent is not part of this */ }, ports: {
      now: () => 1000, account: () => ({ concurrency: null, factor: 1 }), store: key => key, event: e => events.push(e),
      bodies: (): BodyFact[] => [{ id: 'body', host: 'host', kind: 'in-process', universe: 'test', online: true, ramFreeMb: 1000, rssByLevel: { L0: { rssMb, at: 1000 } }, freeSlots: 9 }],
      run: async (env, _body, ctx) => {
        const run = a.port.spawn({ goal: env.taskId, label: env.taskId, owner: 'sim' });
        ctx.signal.addEventListener('abort', () => a.port.abort(run.id), { once: true });
        const end = await run.done;
        return { ok: end.ok, output: end.text };
      },
    } });
    try {
      pool.launch({ taskId: 'endless-1', description: 'sim', prompt: '', universe: 'test', payer: null, bodies: ['in-process'], isolationLevel: 'L0' });
      for (let i = 0; i < 2000 && !a.calls.get('endless-1'); i++) await tick(); // its first tool call, however slow the first start is
      pool.tick();
      const before = [pool.snapshot().live, a.calls.get('endless-1')! > 0];
      rssMb = 1500; pool.tick();
      const asked = pool.snapshot().live;
      for (let i = 0; i < 50; i++) await tick();
      return same([before, events.filter(e => e.kind === 'memory-evict').map(e => e.taskId), asked, pool.snapshot().live, await quiet(a.calls, 'endless-1')],
        [[1, true], ['endless-1'], 1, 0, true]);
    } finally { pool.cancel('scene over'); }
  },
}, {
  id: 'GOAL-ENDLESS-BODY-STOPS-PROOF-OTHERS-RUN',
  title: 'While one body holds its place for four hours, the other goals are placed and finish',
  async run() {
    const a = bodies(), ids = ['endless-1', ...Array.from({ length: 12 }, (_, i) => `short-${i + 1}`)];
    const run = await batch(ids, a.port, { ramMb: 7_000 });
    const short = ids.slice(1);
    return same([run.slots, short.every(id => run.states[id] === 'done' && run.ended[id]! < BODY_MIN / 2), run.states['endless-1']], [2, true, 'timeout']);
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({ ...scene, run: ctx => ownBrain(async () => scene.run(ctx)) }));
