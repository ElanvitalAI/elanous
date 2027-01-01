// SUBAGENT-SCALE-OUT — the Agent tool's production path with an overflow port bound: past the local ceiling a launch runs on a
// worker host, the parent gets ONE completed registry task per child (addressed by its task id), and an offline host re-dispatches.
// Expectations are independent literals (규칙 11).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout, dispatchAgent } from './agent.js';
import { globalAgentRegistry } from '../../agent/registry.js';
import { SessionCache } from '../../session/cache.js';
import type { AgentDefinition } from '../../agent/types.js';
import type { LLMProvider } from '../../llm.js';
import { spawnSync } from 'node:child_process';
import { bindSubagentOverflow, remoteChildHarnessCommand, type SubagentOverflowPort } from '../../worker/subagent-overflow.js';
import { HostOfflineError, type OverflowHost } from '../../worker/subagent-scale-out.js';

const stubDef: AgentDefinition = { name: 'researcher', systemPrompt: 'You research.', tools: [] };

function parkedProvider(releases: Array<() => void>, calls: { count: number }): LLMProvider {
  return {
    name: 'parked', defaultModel: 'parked', available: () => true,
    async *streamChat() {
      calls.count += 1;
      await new Promise<void>((r) => { releases.push(r); });
      yield { type: 'text', delta: 'local done' };
    },
    async *chat() {},
  };
}

async function waitFor(pred: () => boolean, label: string, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return; await new Promise<void>((r) => setTimeout(r, 2)); }
  throw new Error(`timed out waiting for: ${label}`);
}

function fakePort(opts: { offline?: Set<string>; hosts?: OverflowHost[] } = {}) {
  const runs: string[] = [];
  const pending: Array<{ host: string; resolve: (o: string) => void; reject: (e: unknown) => void }> = [];
  const port: SubagentOverflowPort = {
    async hosts() { return opts.hosts ?? [{ name: 'worker-b', target: 'child-harness', online: true, freeSlots: 6 }, { name: 'worker-a', target: 'child-harness', online: true, freeSlots: 2 }]; },
    runRemote(env, host) {
      runs.push(`${host}:${env.prompt}`);
      if (opts.offline?.has(host)) return Promise.reject(new HostOfflineError(host));
      return new Promise((resolve, reject) => { pending.push({ host, resolve: (o) => resolve({ ok: true, output: o }), reject }); });
    },
  };
  return { port, runs, pending };
}

const done: string[] = [];
let sub: { dispose(): void } | null = null;
beforeEach(() => {
  globalAgentRegistry.clear();
  done.length = 0;
  sub = globalAgentRegistry.onTaskDone((t) => { done.push(`${t.id}:${t.state}:${t.result}`); });
});
afterEach(() => { sub?.dispose(); bindSubagentOverflow(null); globalAgentRegistry.clear(); });

async function fillLocal(sessionCache: SessionCache, releases: Array<() => void>, calls: { count: number }): Promise<void> {
  for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++)
    await dispatchAgent({ description: `local ${i}`, prompt: `local ${i}`, run_in_background: true }, { provider: parkedProvider(releases, calls), sessionCache, resolveAgentDef: () => stubDef });
  await waitFor(() => calls.count === AGENT_TOOL_BACKGROUND_FANOUT_CEILING, 'local slots full');
}

describe('Agent tool overflow — past the local ceiling', () => {
  test('a bound port → the next launch runs on the host with most free slots · one completed task · the local slot count unchanged', async () => {
    const releases: Array<() => void> = [];
    const calls = { count: 0 };
    const sessionCache = new SessionCache();
    const f = fakePort();
    bindSubagentOverflow(f.port);
    try {
      await fillLocal(sessionCache, releases, calls);
      const r = await dispatchAgent({ run_in_background: true, description: 'overflow one', prompt: 'find the 2026 numbers' }, { provider: parkedProvider(releases, calls), sessionCache, resolveAgentDef: () => stubDef });
      expect(r.background).toBe(true);
      expect(r.output).toBe(`(running on worker host worker-b — taskId=${r.taskId})`);
      await waitFor(() => f.pending.length === 1, 'remote run started');
      expect(f.runs).toEqual(['worker-b:find the 2026 numbers']);
      expect(countSessionBackgroundFanout(sessionCache)).toBe(AGENT_TOOL_BACKGROUND_FANOUT_CEILING);
      f.pending[0]!.resolve('remote answer');
      await waitFor(() => done.length === 1, 'remote task completed');
      expect(done).toEqual([`${r.taskId}:done:remote answer`]);
      expect(globalAgentRegistry.get(r.taskId)?.state).toBe('done');
    } finally {
      for (const rel of releases) rel();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'drained');
    }
  });

  test('the first host offline → re-dispatched to the next · still one completed task', async () => {
    const releases: Array<() => void> = [];
    const calls = { count: 0 };
    const sessionCache = new SessionCache();
    const f = fakePort({ offline: new Set(['worker-b']) });
    bindSubagentOverflow(f.port);
    try {
      await fillLocal(sessionCache, releases, calls);
      const r = await dispatchAgent({ run_in_background: true, description: 'overflow two', prompt: 'p2' }, { provider: parkedProvider(releases, calls), sessionCache, resolveAgentDef: () => stubDef });
      await waitFor(() => f.pending.length === 1, 're-dispatched run started');
      expect(f.runs).toEqual(['worker-b:p2', 'worker-a:p2']);
      f.pending[0]!.resolve('from worker-a');
      await waitFor(() => done.length === 1, 'completed');
      expect(done).toEqual([`${r.taskId}:done:from worker-a`]);
    } finally {
      for (const rel of releases) rel();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'drained');
    }
  });

  test('a remote child crash → one error task naming the host', async () => {
    const releases: Array<() => void> = [];
    const calls = { count: 0 };
    const sessionCache = new SessionCache();
    const f = fakePort();
    bindSubagentOverflow(f.port);
    try {
      await fillLocal(sessionCache, releases, calls);
      const r = await dispatchAgent({ run_in_background: true, description: 'overflow three', prompt: 'p3' }, { provider: parkedProvider(releases, calls), sessionCache, resolveAgentDef: () => stubDef });
      await waitFor(() => f.pending.length === 1, 'remote run started');
      f.pending[0]!.reject(new Error('exit 1 · out of memory'));
      await waitFor(() => done.length === 1, 'failed');
      expect(done).toEqual([`${r.taskId}:error:child crashed on worker-b: exit 1 · out of memory`]);
    } finally {
      for (const rel of releases) rel();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'drained');
    }
  });

  test('no port bound and no available host → the local queue drains', async () => {
    const releases: Array<() => void> = [];
    const calls = { count: 0 };
    const sessionCache = new SessionCache();
    try {
      await fillLocal(sessionCache, releases, calls);
      const r = await dispatchAgent({ description: 'queued no hosts', prompt: 'p4', run_in_background: true }, { provider: parkedProvider(releases, calls), sessionCache, resolveAgentDef: () => stubDef, overflowLiveOptions: { timeoutMs: 1000, hostNames: async () => [] } });
      expect(r.output).toBe(`(queued for background — taskId=${r.taskId})`);
      expect(globalAgentRegistry.get(r.taskId)?.state).toBe('pending');
    } finally {
      for (const rel of releases) rel();
      await waitFor(() => calls.count === AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1, 'queued launch ran');
      for (const rel of releases) rel();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'drained');
    }
  });

  test('no port bound → the old shared queue (a pending ticket, no remote run)', async () => {
    const releases: Array<() => void> = [];
    const calls = { count: 0 };
    const sessionCache = new SessionCache();
    try {
      await fillLocal(sessionCache, releases, calls);
      const r = await dispatchAgent({ description: 'queued', prompt: 'p4', run_in_background: true }, { provider: parkedProvider(releases, calls), sessionCache, resolveAgentDef: () => stubDef, overflowLiveOptions: { timeoutMs: 1000, hostNames: async () => [] } });
      expect(r.output).toBe(`(queued for background — taskId=${r.taskId})`);
      expect(globalAgentRegistry.get(r.taskId)?.state).toBe('pending');
    } finally {
      for (const rel of releases) rel();
      await waitFor(() => calls.count === AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1, 'queued launch ran');
      for (const rel of releases) rel();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'drained');
    }
  });
});

test('slow host discovery returns a queue ticket and never launches a late remote child', async () => {
  const releases: Array<() => void> = [];
  const calls = { count: 0 };
  const sessionCache = new SessionCache();
  let finishDiscovery!: (hosts: OverflowHost[]) => void;
  let remoteRuns = 0;
  bindSubagentOverflow({
    hosts: () => new Promise(resolve => { finishDiscovery = resolve; }),
    async runRemote() { remoteRuns++; return { ok: true, output: 'unexpected' }; },
  });
  try {
    await fillLocal(sessionCache, releases, calls);
    const result = await dispatchAgent({ description: 'slow discovery', prompt: 'slow discovery', run_in_background: true },
      { provider: parkedProvider(releases, calls), sessionCache, resolveAgentDef: () => stubDef });
    expect(result.output).toBe(`(queued for background — taskId=${result.taskId})`);
    finishDiscovery([{ name: 'worker-a', target: 'child-harness', online: true, freeSlots: 4 }]);
    releases[0]!();
    await waitFor(() => calls.count === AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1, 'queued work started');
    expect(remoteRuns).toBe(0);
    expect(globalAgentRegistry.get(result.taskId)?.state).toBe('running');
  } finally {
    for (const release of releases) release();
    await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'slow discovery drained');
  }
});

describe('nesting across hosts', () => {
  test('a process marked ELANOUS_SUBAGENT_DEPTH=1 (a remote child) refuses every Agent launch with one line', async () => {
    process.env.ELANOUS_SUBAGENT_DEPTH = '1';
    try {
      const r = await dispatchAgent({ description: 'nested', prompt: 'p' }, { resolveAgentDef: () => stubDef });
      expect(r.taskId).toBe('nested-fan-out');
      expect(r.output).toBe('NOT SPAWNED — nested fan-out refused: this process is a subagent (depth 1) and does not launch subagents (nesting.max_depth 1). Do the work here.');
      expect(globalAgentRegistry.list().length).toBe(0);
    } finally { delete process.env.ELANOUS_SUBAGENT_DEPTH; }
  });

  test('the remote command marks the child as a subagent and survives a quote in the goal (real shell round trip)', async () => {
    const cmd = remoteChildHarnessCommand(['printf', '%s|%s', '{goal}', '$ELANOUS_SUBAGENT_DEPTH'], { taskId: 't', description: 'look up', prompt: "it's 2026", subagentType: 'general-purpose', depth: 0 });
    expect(cmd.startsWith("bash -lc 'ELANOUS_SUBAGENT_DEPTH=1 ")).toBe(true);
    const out = spawnSync('sh', ['-c', cmd.replace('bash -lc', 'bash -c')], { encoding: 'utf8' }).stdout;
    expect(out).toBe("look up\n\nit's 2026|$ELANOUS_SUBAGENT_DEPTH");
  });
});
