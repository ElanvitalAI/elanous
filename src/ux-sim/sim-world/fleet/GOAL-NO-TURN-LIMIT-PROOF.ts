// NO-TURN-LIMIT: work is never ended by how many tools it used; a loop that brings nothing new still ends, and waiting is not a loop.
// Real: the subagent registry, its fleet port and tool loop, the relay mission's loop, both policy files. Synthetic: the brain, the tools, the clock.
import { AgentRegistry } from '../../../agent/registry.js';
import { loadHqRelayMissionPolicy } from '../../../agent-mission/hq-relay-mission.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { relayTryLoop } from '../../../llm/brain-relay/cli.js';
import { resolveAgentToolMaxTurns } from '../../../skills/tools/agent.js';
import { loadWorkerCapabilityPolicy } from '../../../worker/capability-policy.js';
import { agentRegistrySubagentPort } from '../../../worker/fleet-subagent.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

type Call = { name: string; args: Record<string, unknown> };
/** What the brain asks next, given how many calls came back; null = it answers. */
type Plan = (n: number, last: string) => Call | null;
const DONE = 'PR ready · tests pass';

async function withClock<T>(run: (advance: (sec: number) => void) => Promise<T>): Promise<T> {
  const real = Date.now;
  let t = real();
  Date.now = () => t;
  try { return await run(sec => { t += sec * 1000; }); } finally { Date.now = real; }
}

/** This scene brings its own brain. A simulated run, or a test before this one in the same process, may have switched every brain to the common fake. */
const FAKE = ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE'] as const;
async function ownBrain<T>(run: () => Promise<T>): Promise<T> {
  const before = FAKE.map(key => process.env[key]);
  for (const key of FAKE) delete process.env[key];
  try { return await run(); } finally { FAKE.forEach((key, i) => { if (before[i] !== undefined) process.env[key] = before[i]; }); }
}

/** One goal in a real subagent body on a GLM brain. */
const subagent = (plan: Plan, tool: (call: Call, n: number) => { out: string; sec: number }, think = 1) => withClock(async advance => {
  let n = 0, turns = 0, last = '';
  const provider: LLMProvider = { name: 'zai', defaultModel: 'sim-model', available: () => true,
    async *streamChat(_messages, opts) {
      advance(think);
      const call = ++turns > 1000 ? null : plan(n, last);
      // a brain can only ask for what it is offered
      const offered = !call || opts?.tools?.some(t => t.name === call.name);
      yield (!offered ? { type: 'text', delta: `No ${call!.name} tool any more` } : call ? { type: 'tool_call', id: `c${n}`, ...call } : { type: 'text', delta: DONE }) as LLMStreamEvent;
    }, async *chat() { /* unused */ } };
  const port = agentRegistrySubagentPort(new AgentRegistry(), {
    definition: { name: 'fleet-subagent', systemPrompt: 'Do the goal.', tools: ['Grep', 'Bash'] }, provider, maxTurns: resolveAgentToolMaxTurns(undefined),
    tools: ['Grep', 'Bash'].map(name => ({ name, description: name, parameters: { type: 'object' as const } })),
    dispatchTool: async (name, args) => { const r = tool({ name, args }, n++); advance(r.sec); last = r.out; return r.out; },
  });
  const started = Date.now();
  const result = await port.spawn({ goal: 'Do the goal', label: 'goal', owner: 'sim' }).done;
  return { ran: n, ok: result.ok, text: result.text, min: Math.round((Date.now() - started) / 60_000) };
});

/** The same in a relay mission, which has a loop of its own. */
const mission = (plan: Plan, tool: (call: Call, n: number) => { out: string; sec: number }, think = 1) => withClock(async advance => {
  let n = 0, turns = 0, last = '';
  const provider = { async *streamChat(_m: unknown, o?: Record<string, unknown>) {
    (o?.onResolvedProvider as ((name: string, model: string) => void) | undefined)?.('acp:hq agy', 'x');
    advance(think);
    const call = ++turns > 1000 ? null : plan(n, last);
    yield (call ? { type: 'tool_call', id: `c${n}`, name: 'RunShell', args: call.args } : { type: 'text', delta: DONE }) as LLMStreamEvent;
  } };
  const r = await relayTryLoop(provider as never, 'Do the goal', '/', async command => {
    const got = tool({ name: 'RunShell', args: { command } }, n++); advance(got.sec); last = got.out; return { exit: 0, out: got.out };
  }, loadHqRelayMissionPolicy().turns, 'sim');
  return { ran: n, ok: r.ok, text: r.error ?? r.answer };
});

const same = (got: unknown, want: unknown): SimWorldScenarioOutcome => JSON.stringify(got) === JSON.stringify(want) ? { ok: true }
  : simWorldFailure('the body ended at the wrong place', JSON.stringify({ got, want }));

const scenes: readonly SimWorldScenario[] = [{
  id: 'GOAL-NO-TURN-LIMIT-PROOF',
  title: 'Work that uses 300 tools runs to its end, in a subagent and in a relay mission',
  async run() {
    const plan: Plan = n => n < 300 ? { name: n % 20 ? 'Grep' : 'Bash', args: { command: `step ${n}`, pattern: `p${n}` } } : null;
    const work = (_: Call, n: number) => ({ out: `result ${n}`, sec: 5 });
    const a = await subagent(plan, work), b = await mission(plan, work);
    return same([a.ran, a.ok, a.text, b], [300, true, DONE, { ran: 300, ok: true, text: DONE }]);
  },
}, {
  id: 'GOAL-NO-TURN-LIMIT-PROOF-LOOP',
  title: 'A body that asks the same two things and hears the same is ended, and says why',
  async run() {
    const plan: Plan = n => ({ name: 'Bash', args: { command: n % 2 ? 'cat a.ts' : 'cat b.ts' } });
    const work = (call: Call) => ({ out: String(call.args.command), sec: 1 });
    const read = (call: Call) => ({ out: String(call.args.command), sec: 0 });
    // 900 quick calls stay under the time, so the count alone ends nothing
    const fast = await subagent(n => n < 900 ? plan(n, '') : null, read);
    const a = await subagent(plan, read, 10), b = await mission(plan, read, 10);
    return same([fast.ok, a.ok, a.min, /^no new result in \d+ calls over 21 min$/.test(a.text), b.ok, /^no new result in \d+ calls over 21 min$/.test(b.text)],
      [true, false, 21, true, false, true]);
  },
}, {
  id: 'GOAL-NO-TURN-LIMIT-PROOF-WAITING',
  title: 'Reading the same silent log for two hours while a test run works is not a loop',
  async run() {
    const quiet = 120 * 60;
    // the run is in the background and each look is instant; the brain itself takes about 20 seconds between looks
    const looks = (start: string): Plan => (n, last) => last === 'exit 0' ? null : { name: 'Bash', args: { command: n ? 'tail -n 3 test.log' : start } };
    const run = () => { let at = 0; return (call: Call) => { at += 20; return { out: call.args.command === 'tail -n 3 test.log' ? (at > quiet ? 'exit 0' : '') : 'started', sec: 0 }; }; };
    const background = 'bun test src/a.test.ts > test.log 2>&1 &';
    const a = await subagent(looks(background), run(), 20), b = await mission(looks(background), run(), 20);
    // the same, but each look waits by itself and nothing was started here
    const c = await subagent((n, last) => last === 'exit 0' ? null : { name: 'Bash', args: { command: 'sleep 60; tail -n 3 test.log' } }, (_, n) => ({ out: n < 119 ? '' : 'exit 0', sec: 60 }));
    return same([a.ok, a.text, b.ok, c.ok, c.ran], [true, DONE, true, true, 120]);
  },
}, {
  id: 'GOAL-NO-TURN-LIMIT-PROOF-CHANGED-LATE',
  title: 'What a body waits for comes just after its looks are refused: it sees it and goes on',
  async run() {
    // a look every 10 seconds; the state changes 30 seconds after the time at which repeated looks are refused
    const plan: Plan = (_, last) => last === 'ready' ? null : { name: 'Bash', args: { command: 'cat state' } };
    const changes = (loadWorkerCapabilityPolicy().noProgress.minutes * 60 + 30) * 1000;
    const late = () => { let from = 0; return () => { from ||= Date.now(); return { out: Date.now() - from >= changes ? 'ready' : 'busy', sec: 0 }; }; };
    const a = await subagent(plan, late(), 10), b = await mission(plan, late(), 10);
    return same([a.ok, a.text, b.ok, b.text], [true, DONE, true, DONE]);
  },
}, {
  id: 'GOAL-NO-TURN-LIMIT-PROOF-WAIT-IS-OVER',
  title: 'The longer wait ends with the background work: a loop after it is ended as early as any other',
  async run() {
    // start a run, look until it has ended, read what it wrote, then ask the same two things for ever
    const plan: Plan = n => ({ name: 'Bash', args: { command: ['bun test > test.log 2>&1 &', 'tail test.log', 'tail test.log', 'cat report'][n] ?? (n % 2 ? 'cat a.ts' : 'cat b.ts') } });
    const work = (call: Call, n: number) => ({ out: n === 1 ? '' : String(call.args.command), sec: 0 });
    const a = await subagent(plan, work, 10), b = await mission(plan, work, 10), early = /^no new result in \d+ calls over 21 min$/;
    return same([a.ok, early.test(a.text), b.ok, early.test(b.text)], [false, true, false, true]);
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({ ...scene, run: ctx => ownBrain(async () => scene.run(ctx)) }));
