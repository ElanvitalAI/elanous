// SUBAGENT-CODE-BODY-ARG: a subagent that owes a delivery walks research → make → verify → record in one graph run, and a missing
// delivery gets one ARG repair node there. Before, the check ran outside the graph and every ask started the whole graph again.
// The registry, the runner, the graph and its ledger are real; only the model replies and the delivery facts are synthetic.
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { chooseSubagentBody, loadSubagentGraphBodyPolicy, runSubagentGraphBody } from '../../../agent/graph-body.js';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';
import { codeMemberScene } from './subagent-code-member.js';

const call = (name: string) => [{ type: 'tool_call', id: name, name, args: { file: 'f.ts' } } as LLMStreamEvent];
const say = (delta: string) => [{ type: 'text', delta } as LLMStreamEvent];

/** One subagent whose host sees a delivery after `editsNeeded` edits and may ask `asks` more times. */
async function deliveryScene(state: string, rounds: LLMStreamEvent[][], editsNeeded: number, asks: number, checked = true, edit?: () => Promise<unknown>) {
  const previous = getTestStateRoot(); setTestStateRoot(state);
  try {
    let edits = 0, asked = 0, requests = 0;
    const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat(_messages, opts) {
        requests++;
        const round = rounds.shift() ?? say('I have nothing more.');
        if (!round.length) await new Promise((_, reject) => { opts!.signal!.addEventListener('abort', () => reject(opts!.signal!.reason), { once: true }); });
        yield* round;
      }, async *chat() { /* unused */ } };
    const registry = new AgentRegistry(), { task, events } = registry.spawn({ definition: { name: 'member', systemPrompt: 'Make.', tools: ['Read', 'Edit'], omitInheritedContext: true },
      prompt: 'Change f.ts.', provider, tools: ['Read', 'Edit'].map(name => ({ name, description: name, parameters: { type: 'object' } })),
      dispatchTool: async name => { if (name === 'Edit') { await edit?.(); edits++; } return 'ok'; },
      ...(checked ? { delivery: { open: () => true, gap: () => edits < editsNeeded ? 'there is no commit' : null,
        take: () => asked < asks && ++asked > 0, ask: (gap: string) => `Not delivered yet: ${gap}` } } : {}) });
    let error: string | undefined;
    for await (const e of events) if (e.type === 'error') error = e.message;
    const run = listGraphRuns(state).runs.find(r => (r.input as { task?: string } | undefined)?.task === task.id);
    return { state: task.state, result: task.result, asked, requests, status: run?.status, path: run?.path, ...(edit ? { error, again: registry.canResume(task.id) } : {}) };
  } finally { setTestStateRoot(previous ?? null); }
}

/** Importing the CLI pins the whole process to the fake model, which then outranks the model this scene passes in. */
async function withOwnModel<T>(run: () => Promise<T>): Promise<T> {
  const pins = ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE'].map(k => [k, process.env[k]] as const);
  for (const [k] of pins) delete process.env[k];
  try { return await run(); } finally { for (const [k, v] of pins) if (v !== undefined) process.env[k] = v; }
}

const repairs = (path: readonly string[]) => path.filter(n => n.startsWith('repair-')).length;
const cases: Record<string, { title: string; run(root: string): Promise<{ got: unknown; want: unknown }> }> = {
  'SUBAGENT-CODE-BODY-ARG-ONE-RUN': {
    title: 'A capsule body that stops before it wrote anything goes on to make inside its own graph run',
    async run(root) {
      const r = await codeMemberScene(join(root, 'member'), 'early-end');
      const runs = listGraphRuns(join(root, 'member', 'state')).runs.filter(x => x.path.includes('research'));
      return { got: [r.ok, runs.map(x => x.path)], want: [true, [['research', 'route', 'verify', 'supervise', 'make', 'route', 'verify', 'record', 'done']]] };
    },
  },
  'SUBAGENT-CODE-BODY-ARG-PHASES': {
    title: 'The walk follows the tools the model calls, and a delivered body costs no extra model call',
    async run(root) {
      const r = await deliveryScene(join(root, 'state'), [call('Read'), call('Read'), call('Edit'), call('Edit'), say('Changed f.ts.')], 1, 3);
      return { got: r, want: { state: 'done', result: 'Changed f.ts.', asked: 0, requests: 5, status: 'done',
        path: ['research', 'tools', 'make', 'route', 'verify', 'record', 'done'] } };
    },
  },
  'BODY-WALKS-ALL-NODES': {
    title: 'A body whose research turn ended as an interim report still writes, is repaired and records, each in the node that names it',
    async run(root) {
      const r = await deliveryScene(join(root, 'state'), [call('Read'), say('Interim: the tool budget ran out.'), call('Edit'), say('Changed f.ts.'), call('Edit'), say('Committed.')], 2, 3);
      return { got: r, want: { state: 'done', result: 'Committed.', asked: 2, requests: 6, status: 'done',
        path: ['research', 'route', 'verify', 'supervise', 'make', 'route', 'verify', 'supervise', 'resume', 'repair-1', 'verify', 'record', 'done'] } };
    },
  },
  'SUBAGENT-CODE-BODY-ARG-ONE-NODE': {
    title: 'A repair that does not deliver ends the run undelivered with its last words: ARG adds one node, never a second',
    async run(root) {
      const r = await deliveryScene(join(root, 'state'), [say('I read the code.'), call('Edit'), say('I tried.')], 9, 3);
      return { got: r, want: { state: 'done', result: 'I have nothing more.', asked: 2, requests: 4, status: 'failed',
        path: ['research', 'route', 'verify', 'supervise', 'make', 'route', 'verify', 'supervise', 'resume', 'repair-1', 'verify', 'supervise', 'undelivered'] } };
    },
  },
  'SUBAGENT-CODE-BODY-ARG-NO-ASKS-LEFT': {
    title: 'When the shared count of asks is spent, ARG adds nothing and no model call is made',
    async run(root) {
      const r = await deliveryScene(join(root, 'state'), [say('I read the code.')], 1, 0);
      return { got: r, want: { state: 'done', result: 'I read the code.', asked: 0, requests: 1, status: 'failed', path: ['research', 'route', 'verify', 'supervise', 'undelivered'] } };
    },
  },
  'SUBAGENT-CODE-BODY-ARG-REPAIR-WALL': {
    title: 'A step without progress ends undelivered and one that keeps moving is not cut; a tool that never ends closes its session and folder',
    async run(root) {
      const { idleMs: idle, stopGraceMs: grace } = loadSubagentGraphBodyPolicy().policy!, timeout = AbortSignal.timeout;
      AbortSignal.timeout = ms => timeout.call(AbortSignal, ms === idle ? 400 : ms === grace ? 600 : ms); // the policy's minutes, played in 400 ms and 600 ms
      try {
        const repair = await deliveryScene(join(root, 'repair'), [call('Edit'), call('Edit'), say('Half of it.'), []], 3, 3), make = await deliveryScene(join(root, 'make'), [say('I read the code.'), []], 1, 3);
        const midway = await deliveryScene(join(root, 'midway'), [say('I read the code.'), call('Edit'), call('Edit'), []], 3, 3);
        // A step that ignores the abort and answers «done» after the limit, with the change made: that is not a delivery.
        let steps = 0, made = false;
        const { policy } = loadSubagentGraphBodyPolicy(), previous = getTestStateRoot(); setTestStateRoot(join(root, 'deaf'));
        const deaf = await runSubagentGraphBody('Change f.ts.', chooseSubagentBody('Change f.ts.', policy, true), policy!, { taskId: 'deaf', agent: 'member',
          runOnce: async () => { if (!steps++) return 'I read the code.'; await Bun.sleep(700); made = true; return 'Changed f.ts.'; },
          delivery: { open: () => true, gap: () => made ? null : 'there is no commit', take: () => true, ask: gap => gap }, edited: () => false, pushUser: () => {}, toolCount: () => 1,
          classify: () => 'done', continuePrompt: '', prefacePrompt: '', continueCap: 1, incompleteLine: () => 'incomplete' }).finally(() => setTestStateRoot(previous ?? null));
        // A tool that never ends: the body still returns, and neither its session nor its folder may be used again.
        const stuck = await deliveryScene(join(root, 'stuck'), [say('I read the code.'), call('Edit')], 1, 3, true, () => new Promise(() => {}));
        // Six edits of 250 ms take longer than two idle spans, but each one is progress; so is one silent tool that runs for three spans.
        const slow = await deliveryScene(join(root, 'slow'), [say('I read the code.'), ...Array.from({ length: 6 }, () => call('Edit')), say('Changed f.ts.')], 6, 3, true, () => Bun.sleep(250));
        const silent = await deliveryScene(join(root, 'silent'), [say('I read the code.'), call('Edit'), say('Changed f.ts.')], 1, 3, true, () => Bun.sleep(1300));
        return { got: [repair, make, midway, [slow.state, slow.result, slow.status, silent.result, silent.status], stuck, [deaf.text, deaf.terminal, made]], want: [
          { state: 'done', result: 'Half of it.', asked: 1, requests: 4, status: 'failed', path: ['research', 'tools', 'make', 'route', 'verify', 'supervise', 'resume', 'repair-1', 'undelivered'] },
          { state: 'done', result: 'I read the code.', asked: 1, requests: 2, status: 'failed', path: ['research', 'route', 'verify', 'supervise', 'make', 'undelivered'] },
          { state: 'done', result: 'I read the code.', asked: 1, requests: 4, status: 'failed', path: ['research', 'route', 'verify', 'supervise', 'make', 'undelivered'] },
          ['done', 'Changed f.ts.', 'done', 'Changed f.ts.', 'done'],
          { state: 'error', result: undefined, asked: 1, requests: 2, status: 'failed', path: ['research', 'route', 'verify', 'supervise', 'make', 'undelivered'], error: `undelivered: a step still runs ${grace}ms after it was stopped · do not reuse its folder or session`, again: false },
          ['I read the code.', 'undelivered', true]] };
      } finally { AbortSignal.timeout = timeout; }
    },
  },
  'SUBAGENT-CODE-BODY-ARG-SHARED-COUNT': {
    title: 'A body that never delivers is asked exactly as often as the policy says, counting the asks inside its graph and outside together',
    async run(root) {
      const r = await codeMemberScene(join(root, 'member'), 'never') as { ok: boolean; turns: number; cap: number };
      const runs = listGraphRuns(join(root, 'member', 'state')).runs.filter(x => x.path.includes('research'));
      return { got: [r.ok, r.turns, runs.length > 0 && runs.every(x => repairs(x.path) === 0)], want: [true, r.cap + 1, true] };
    },
  },
  'SUBAGENT-CODE-BODY-ARG-PLAIN-STAYS-LIGHT': {
    title: 'A plain question without a checked delivery starts no graph',
    async run(root) {
      const r = await deliveryScene(join(root, 'state'), [call('Read'), say('It exports f.')], 1, 3, false);
      return { got: r, want: { state: 'done', result: 'It exports f.', asked: 0, requests: 2, status: undefined, path: undefined } };
    },
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(cases).map(([id, c]) => ({
  id, title: c.title,
  async run(ctx) {
    const { got, want } = await withOwnModel(() => c.run(join(ctx.universeRoot, id)));
    ctx.recorder.event('code-body', { got });
    return Bun.deepEquals(got, want) ? { ok: true as const } : { ok: false as const, reason: 'the code body took another walk', diff: JSON.stringify({ got, want }) };
  },
}));
