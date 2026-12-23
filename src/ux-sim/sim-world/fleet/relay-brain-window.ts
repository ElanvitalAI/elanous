// RELAY-BRAIN-WINDOW — the real body, tool loop, compaction, relay client and relay handler; only the brain behind the relay is synthetic. On 12-22 a body
// thinking through `hq:agy` (a 1,000,000-token brain) was given 32,000 because no catalog knows that name: what it had read was dropped 14
// times in 6 minutes, it read the same files again, and wrote nothing. The brain below does the same: it asks for whatever it cannot see.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { shouldAutoCompact, resolveAutoCompactWindow } from '../../../compact/auto.js';
import { debug } from '../../../debug/log.js';
import type { LLMMessage, LLMProvider } from '../../../llm.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { liveRelayRef, loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { resolveModelContextWindow } from '../../../models/context-window.js';
import type { SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
const seen = (messages: LLMMessage[]) => messages.flatMap(m => typeof m.content === 'string' ? [] : m.content.flatMap(b => b.type === 'tool_result' && typeof b.content === 'string' ? [b.content] : [])).join('\n');
/** A body that must have `files` files in view to write. `forgetful` = it goes on although an early one is gone, as a body with a plan does. */
async function body(backend: string, files: number, forgetful = false) {
  let reads = 0, made = 0;
  const brain: LLMProvider = { name: 'sim', defaultModel: 'sim', available: () => true, async *chat() { /* tool path only */ },
    async *streamChat(messages) {
      const view = seen(messages), next = forgetful ? (reads < files ? reads : -1) : Array.from({ length: files }, (_, i) => i).findIndex(i => !view.includes(`FILE-${i}-`));
      if (made) { yield { type: 'text', delta: 'Written.' }; yield { type: 'finish', reason: 'stop' }; return; }
      yield next >= 0 ? { type: 'tool_call', id: `r-${reads}`, name: 'Make', args: { look: next, nth: reads } } : { type: 'tool_call', id: 'write', name: 'Make', args: { write: true } };
      yield { type: 'finish', reason: 'tool_calls' };
    } };
  const policy = { ...loadRelayPolicy(join(REPO, 'graphs/policies/llm/mix.yaml')).policy, queueWaitSec: 1 };
  const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy, {}), token: () => 'sim-token', tailnetPeer: () => '100.64.0.7',
    refOf: b => ({ ref: `${b}:sim`, provider: b }), provider: () => brain, endSession: () => 1, record: () => {} });
  const env = { ELANOUS_BRAIN_RELAY_URL: 'http://100.64.0.1:7841', ELANOUS_BRAIN_RELAY_TOKEN: 'sim-token' }, before = Object.keys(env).map(k => [k, process.env[k]] as const), web = globalThis.fetch;
  Object.assign(process.env, env); _resetRelayClientForTest();
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => relay.handle(new Request(input instanceof URL ? String(input) : input, init))) as typeof fetch;
  try {
    const { task, events } = new AgentRegistry().spawn({ definition: { name: 'implementer', systemPrompt: 'Implement the task.', tools: ['Make'], omitInheritedContext: true }, prompt: 'Read the files, then write.', provider: makeHqRelayProvider(backend), maxTurns: files * 4,
      tools: [{ name: 'Make', description: 'Look at a file or write the change.', parameters: { type: 'object' } }],
      dispatchTool: async (_name, args) => { if (args.write) { made++; return 'written'; } reads++; return `FILE-${String(args.look)}-` + 'line of code; '.repeat(520); } });
    for await (const _event of events) { /* drive the real body */ }
    if (task.error) throw Error(String(task.error));
    const mark = task.messages.find(m => typeof m.content === 'string' && m.content.startsWith('[subagent checkpoint]\n'));
    return { state: task.state, reads, made, dropped: (JSON.parse(String(mark!.content).split('\n').slice(1).join('\n')) as { compactions: number }).compactions };
  } finally { globalThis.fetch = web; for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v; _resetRelayClientForTest(); }
}
/** The warnings about a guessed window while `run` runs. */
function said(run: () => void): { model: string; contextWindow: number; why?: string }[] {
  const rows: ReturnType<typeof said> = [], log = debug.log;
  debug.log = ((category: string, event: string, data: never) => { if (category === 'compact.window' && event === 'unknown-brain-default-window') rows.push(data); }) as typeof debug.log;
  try { run(); } finally { debug.log = log; }
  return rows;
}
const scene = (id: string, title: string, run: (root: string) => Promise<Record<string, unknown>>): SimWorldScenario => ({ id, title, async run(ctx) {
  try { ctx.recorder.event('relay-window', await run(ctx.universeRoot)); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'a relayed body lost what it had read, or its window is a guess', diff: String(error).slice(0, 1200) }; }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('RELAY-BRAIN-WINDOW', 'A body on any HQ relay brain reads fourteen files once, keeps them and writes', async () => {
    const out: Record<string, unknown> = {};
    for (const backend of ['agy', 'codex', 'claude', 'grok']) {
      const r = await body(backend, 14); out[backend] = r;
      assert.deepEqual(r, { state: 'done', reads: 14, made: 1, dropped: 0 });
    }
    return out;
  }),
  scene('RELAY-BRAIN-WINDOW-FITS', 'The declared conversation is at or below the window of every backend that may serve the next turn', async () => {
    const { policy, errors } = loadRelayPolicy(join(REPO, 'graphs/policies/llm/mix.yaml')); assert.deepEqual(errors, []);
    const windows = Object.fromEntries(policy.order.map(id => { const { ref } = liveRelayRef(policy.backends[id]!); return [id, resolveModelContextWindow(ref ?? undefined)]; }));
    for (const [id, tokens] of Object.entries(windows)) assert.ok(tokens !== null && tokens >= policy.contextTokens, `${id}: ${tokens} < ${policy.contextTokens}`);
    assert.deepEqual(Object.keys(windows).map(id => resolveModelContextWindow(`hq:${id}`)), Object.keys(windows).map(() => 200_000));
    return { windows, contextTokens: policy.contextTokens };
  }),
  scene('RELAY-BRAIN-WINDOW-STILL-BOUNDED', 'A conversation past the declared size is still shortened, and the body goes on', async () => {
    const r = await body('agy', 90, true);
    assert.deepEqual([r.state, r.reads, r.made], ['done', 90, 1]); assert.ok(r.dropped >= 1 && r.dropped <= 3, String(r.dropped));
    return r;
  }),
  scene('UNKNOWN-BRAIN-WINDOW-SAID', 'A brain nobody knows, a relay name nobody declared too, gets the smallest window, and the log says so once', async () => {
    const id = `x${randomUUID().slice(0, 8)}`, names = [`sim-brain-${id}`, `hq:not-a-backend-${id}`, `hq:${id}-claude`, `hq:${id}-grok`, 'hq:toString'];
    const rows = said(() => {
      for (const name of [...names, ...names]) assert.equal(resolveAutoCompactWindow(name), 32_000, name);
      shouldAutoCompact([], names[0], { enabled: true, triggerRatio: 0.5, preserveLastN: 1, partial: false } as never);
      resolveAutoCompactWindow('hq:agy'); resolveAutoCompactWindow('local:some-model');
    }).filter(r => r.model !== 'hq:toString');
    const file = join(REPO, 'graphs/policies/llm/mix.yaml');
    assert.deepEqual(rows, names.slice(0, 4).map((model, i) => ({ model, contextWindow: 32_000, ...(i ? { why: `${file} declares no relay backend ${model.slice(3)}` } : {}) })));
    return { rows };
  }),
  scene('RELAY-POLICY-UNREADABLE', 'With no readable relay policy no name is declared: every relay brain gets the smallest window, and one row names the file and what is wrong', async root => {
    const before = process.env.LLM_POLICY_PACK_DIR, out: Record<string, unknown> = {};
    try {
      for (const [kind, text, why] of [['gone', null, /ENOENT/u], ['broken', 'hq_relay: [\n', /mix\.yaml: .+/u], ['no-backends', 'version: 1\nhq_relay: { enabled: true }\n', /hq_relay\.backends: a mapping/u]] as const) {
        const dir = join(root, kind); mkdirSync(dir, { recursive: true }); if (text !== null) writeFileSync(join(dir, 'mix.yaml'), text);
        process.env.LLM_POLICY_PACK_DIR = dir;
        const names = ['hq:agy', 'hq:claude', 'hq:grok'], rows = said(() => { for (const name of [...names, ...names]) assert.equal(resolveAutoCompactWindow(name), 32_000, `${kind} ${name}`); });
        assert.deepEqual(rows.map(r => [r.model, r.contextWindow]), names.map(n => [n, 32_000]));
        for (const r of rows) { assert.ok(r.why?.includes(join(dir, 'mix.yaml')), r.why); assert.match(r.why!, why); }
        out[kind] = rows[0];
      }
    } finally { if (before === undefined) delete process.env.LLM_POLICY_PACK_DIR; else process.env.LLM_POLICY_PACK_DIR = before; }
    assert.equal(resolveAutoCompactWindow('hq:agy'), 200_000);
    return out;
  }),
];
