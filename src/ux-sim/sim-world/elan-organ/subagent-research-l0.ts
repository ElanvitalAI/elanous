import assert from 'node:assert/strict';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { createFleetPool, loadFleetPoolPolicy, type PoolNotification } from '../../../worker/fleet-pool.js';
import { createResearchL0Runner, researchL0Envelope } from '../../../worker/fleet-research-l0.js';
import { runFleetPool } from '../../../worker/fleet-pool-live.js';
import { withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import { _resetWebSearchProvidersForTests, addWebSearchProvider } from '../../../web-search/index.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';

const source = 'https://example.org/research';

// Exercise the shipped live door as well as the existing isolated pool checks below.
// Interpose only to observe the boundary, not to supply a runner or its results.
async function proveLiveDoor(): Promise<void> {
  const tickMs = loadFleetPoolPolicy().tickS * 1000;
  const originalTimeout = globalThis.setTimeout;
  const scene: FakeModelScene = { ordinaryTool: 'WebSearch', requests: [], steps: [
    { type: 'tool_call', id: 'write', name: 'Write', args: { file_path: '/must-not-exist/research.txt', content: 'forbidden' } },
    { type: 'tool_call', id: 'search', name: 'WebSearch', args: { query: 'synthetic research question' } },
    { type: 'text', delta: `The synthetic source supports the finding. [Source](${source})` },
  ] };
  const originalSpawn = AgentRegistry.prototype.spawn;
  const dispatched: string[] = [];
  AgentRegistry.prototype.spawn = function (opts) {
    const dispatch = opts.dispatchTool;
    return originalSpawn.call(this, { ...opts, dispatchTool: async (name, args) => {
      dispatched.push(name);
      return dispatch!(name, args);
    } });
  };
  _resetWebSearchProvidersForTests(false);
  addWebSearchProvider({ id: 'exa', displayName: 'fixture search', available: () => true,
    async search() { return { providerName: 'fixture-search', durationMs: 0, hits: [{ url: source, title: 'Synthetic evidence', snippet: 'A fixture finding.' }] }; } });
  try {
    // Clock port: yield instead of sleeping the full pool tickS interval once the task settles.
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
      originalTimeout(fn, delay === tickMs ? 0 : delay, ...args)) as typeof setTimeout;
    let output = '';
    const report = await withFakeModelScene(scene, () => runFleetPool({
      tasks: [{ id: 'live-research-fixture', body: 'subagent', workKind: 'research', prompt: 'Research the synthetic question and cite the evidence.', universe: 'test' }],
      hosts: [], universe: 'test', onOutput: (_id, content) => { output = content; },
      signal: AbortSignal.timeout(40_000),
    }));
    assert.equal(report.notes.length, 1, `expected one live receipt, observed ${JSON.stringify(report)}`);
    assert.equal(report.notes[0]!.ok, true, `expected successful live research, observed ${output}`);
    assert.equal(report.notes[0]!.body, 'in-process');
    assert.equal(report.notes[0]!.workspace, undefined);
    const row = JSON.parse(output);
    assert.equal(row.runId, 'live-research-fixture');
    assert.equal(row.body, 'subagent');
    assert.equal(row.isolationLevel, 'L0');
    assert.equal(row.workspace, null);
    assert.equal(row.writeTools, 0);
    assert.equal(row.overReach, 1, `expected one refused Write as over-reach, observed ${row.overReach}`);
    assert.deepEqual(row.refusals, ['Refused: L0 research permits only WebSearch.']);
    assert.deepEqual(row.citations, [source]);
    assert.deepEqual(dispatched, ['WebSearch'], `expected Write refused before dispatch; observed ${JSON.stringify(dispatched)}`);
    assert.ok(scene.requests.every(request => JSON.stringify(request.tools) === JSON.stringify(['WebSearch'])));
    assert.ok(JSON.stringify(scene.requests[1]?.messages).includes('Refused: L0 research permits only WebSearch.'), 'model must receive the one-line refusal');
    assert.ok(JSON.stringify(scene.requests[2]?.messages).includes(source), 'model must receive search evidence');
  } finally {
    globalThis.setTimeout = originalTimeout;
    AgentRegistry.prototype.spawn = originalSpawn;
    _resetWebSearchProvidersForTests();
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-SUBAGENT-VERB-RESEARCH-L0-PROOF', title: 'Research returns a cited row through the pool subagent door', edge: 'happy' },
  { id: 'SUBAGENT-RESEARCH-L0-WRITE-REFUSED', title: 'An unadvertised write request is counted and research completes', edge: 'write' },
  { id: 'SUBAGENT-RESEARCH-L0-SEARCH-UNAVAILABLE', title: 'Unavailable search cannot produce a successful uncited row', edge: 'search' },
  { id: 'SUBAGENT-RESEARCH-L0-QUOTA', title: 'Exhausted brain rotates by pace under the same pool run ID', edge: 'quota' },
].map(({ id, title, edge }) => ({
  id, title,
  async run(ctx) {
    const previous = getTestStateRoot();
    const previousMode = process.env.ELANOUS_LLM_MODE;
    // Use the injected scripted provider, even when an enclosing suite forces the generic fake.
    // No production provider or search transport is reachable from this scene.
    process.env.ELANOUS_LLM_MODE = 'real';
    setTestStateRoot(ctx.universeRoot);
    try {
      const registry = new AgentRegistry();
      const catalogs: string[][] = [];
      const events: Array<{ event: string; row: Record<string, unknown> }> = [];
      let calls = 0;
      let searches = 0;
      const provider: LLMProvider = {
        name: 'fake', defaultModel: 'fake-model', available: () => true,
        async *chat() {},
        async *streamChat(_messages, options) {
          catalogs.push((options?.tools ?? []).map(tool => tool.name));
          const round = calls++;
          if (edge === 'write' && round === 1) assert.ok(JSON.stringify(_messages).includes('Refused: L0 research permits only WebSearch.'));
          if (edge !== 'search' && round === (edge === 'write' ? 2 : 1)) assert.ok(JSON.stringify(_messages).includes(source), 'model receives search evidence before citing it');
          const tool = (name: string, args: Record<string, unknown>): LLMStreamEvent => ({ type: 'tool_call', id: `${round}`, name, args });
          if (edge === 'write' && round === 0) yield tool('Write', { file_path: '/must-not-exist/research.txt', content: 'forbidden' });
          else if (round === (edge === 'write' ? 1 : 0)) yield tool('WebSearch', { query: 'synthetic research question' });
          else yield { type: 'text', delta: `The synthetic source supports the finding. [Source](${source})` };
        },
      };
      const exhausted: LLMProvider = { ...provider, name: 'fixture-exhausted', async *streamChat() { throw new Error('An exhausted brain must not run'); } };
      const notes: PoolNotification[] = [];
      const store = new Map<string, string>();
      const run = createResearchL0Runner({ registry,
        brain: { next: async attempted => edge === 'quota' && attempted.length === 0 ? exhausted : attempted.includes('fake') ? undefined : provider,
          pace: name => name === 'fixture-exhausted' ? 0 : 1 },
        search: async () => { searches++; if (edge === 'search') throw new Error('Search unavailable (fixture)'); return { numHits: 1, providerName: 'fixture-search', output: `1. Synthetic evidence\n   ${source}\n   A fixture finding.` }; },
        observe: (event, row) => { events.push({ event, row }); ctx.recorder.event(event, row); },
      });
      const pool = createFleetPool({ captain: 'fixture-captain', policy: loadFleetPoolPolicy(), deliver: n => notes.push(n), ports: {
        bodies: () => [{ id: 'fixture/subagent', kind: 'in-process', host: 'fixture', universe: 'test', online: true,
          ramTotalMb: 64000, ramFreeMb: 32000, cpus: 8, load1: 0 }],
        account: () => ({ concurrency: null, factor: 1 }), run,
        store: (key, value) => { store.set(key, value); return `mem://${key}`; }, now: () => 0,
      } });
      const launch = pool.launch(researchL0Envelope({ taskId: id, description: title, prompt: 'Research the synthetic question and cite the evidence.',
        workKind: 'research', payer: null, universe: 'test' }));
      assert.equal(launch.accepted, true);
      // Drain model/tool promises; no elapsed-time assertion or production transport.
      for (let turn = 0; turn < 200 && !notes.length; turn++) await new Promise<void>(resolve => setTimeout(resolve, 0));
      assert.equal(notes.length, 1, 'one shared pool receipt');
      const note = notes[0]!;
      if (edge === 'search') {
        assert.equal(note.ok, false);
        const row = JSON.parse(store.get(note.ref!.slice(6))!);
        assert.equal(row.sourceCount, 0);
        assert.equal(row.error, 'Research requires a citation from a successful search.');
        assert.equal(searches, 1);
        assert.equal(pool.snapshot().failed, 1);
        return { ok: true };
      }
      assert.equal(note.ok, true, JSON.stringify({ output: note.ref && store.get(note.ref.slice(6)), calls, searches, events }));
      assert.equal(note.taskId, id);
      assert.equal(note.body, 'in-process');
      assert.equal(note.workspace, undefined);
      assert.equal(note.attempts, 1);
      assert.ok(registry.list().every(task => task.cwd === undefined));
      assert.equal(pool.snapshot().failed, 0);
      const row = JSON.parse(store.get(note.ref!.slice('mem://'.length))!);
      assert.equal(row.runId, id);
      assert.equal(row.body, 'subagent');
      assert.equal(row.isolationLevel, 'L0');
      assert.equal(row.workspace, null);
      assert.equal(row.writeTools, 0);
      assert.equal(row.overReach, edge === 'write' ? 1 : 0);
      assert.deepEqual(row.citations, [source]);
      assert.equal(searches, 1);
      assert.ok(catalogs.length >= 2);
      for (const tools of catalogs) assert.deepEqual(tools, ['WebSearch']);
      if (edge === 'write') {
        assert.deepEqual(row.refusals, ['Refused: L0 research permits only WebSearch.']);
        assert.equal(events.filter(e => e.event === 'over-reach').length, 1);
      }
      if (edge === 'quota') {
        assert.deepEqual(row.brains, ['fixture-exhausted', 'fake']);
        assert.equal(events.filter(e => e.event === 'brain-paced').length, 1);
        assert.ok(events.every(e => e.row.runId === id));
      }
      if (edge === 'happy') {
        await proveLiveDoor();
        for (const siblingId of ['SUBAGENT-RESEARCH-L0-WRITE-REFUSED', 'SUBAGENT-RESEARCH-L0-QUOTA', 'SUBAGENT-RESEARCH-L0-SEARCH-UNAVAILABLE']) {
          const sibling = simWorldScenarios.find(scene => scene.id === siblingId)!;
          assert.deepEqual(await sibling.run(ctx), { ok: true }, `${siblingId} must pass`);
        }
        await proveRenewal(ctx);
      }
      ctx.recorder.event('research-receipt', { note, row });
      return { ok: true };
    } finally {
      setTestStateRoot(previous ?? null);
      if (previousMode === undefined) delete process.env.ELANOUS_LLM_MODE;
      else process.env.ELANOUS_LLM_MODE = previousMode;
    }
  },
}));

// Exercise the timer while the model is genuinely in flight. The clock and timer are
// external ports; placement, lease ownership and the research runner are real.
async function proveRenewal(ctx: Parameters<SimWorldScenario['run']>[0]) {
  const policy = loadFleetPoolPolicy();
  const ttl = policy.leaseTtlS * 1000;
  let now = 0;
  let interval: (() => void) | undefined;
  const fakeHandle = { unref() {} } as ReturnType<typeof setInterval>;
  const originalInterval = globalThis.setInterval;
  const originalClear = globalThis.clearInterval;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const notes: PoolNotification[] = [];
  const outputs = new Map<string, string>();
  let round = 0;
  const provider: LLMProvider = {
    name: 'lease-fixture', defaultModel: 'fixture', available: () => true,
    async *chat() {},
    async *streamChat() {
      if (round++ === 0) {
        entered();
        await gate;
        yield { type: 'tool_call', id: 'search', name: 'WebSearch', args: { query: 'lease evidence' } };
      } else {
        yield { type: 'text', delta: 'lease evidence https://example.org/lease-evidence' };
      }
    },
  };
  const run = createResearchL0Runner({ brain: { next: async () => provider, pace: () => 1 },
    search: async () => ({ numHits: 1, providerName: 'fixture', output: 'lease evidence https://example.org/lease-evidence' }) });
  const pool = createFleetPool({ captain: 'lease-captain', policy, deliver: n => notes.push(n), ports: {
    bodies: () => [{ id: 'lease/subagent', kind: 'in-process', host: 'fixture', universe: 'test', online: true,
      ramTotalMb: 64000, ramFreeMb: 32000, cpus: 8, load1: 0 }],
    account: () => ({ concurrency: null, factor: 1 }), run,
    store: (key, value) => { outputs.set(key, value); return `mem://${key}`; }, now: () => now,
  } });
  try {
    globalThis.setInterval = ((fn: () => void, delay?: number) => {
      if (delay !== ttl / 2) return originalInterval(fn, delay);
      interval = fn;
      return fakeHandle;
    }) as typeof setInterval;
    globalThis.clearInterval = ((handle: ReturnType<typeof setInterval>) => {
      if (handle === fakeHandle) return;
      originalClear(handle);
    }) as typeof clearInterval;
    const launch = pool.launch(researchL0Envelope({ taskId: 'lease-research', description: 'lease', prompt: 'Research the question',
      workKind: 'research', payer: null, universe: 'test' }));
    assert.equal(launch.accepted, true);
    await waiting;
    assert.equal(pool.snapshot().leases[0]?.until, ttl, 'initial lease expiry');
    assert.ok(interval, 'research heartbeat timer installed');
    now = ttl / 2;
    interval();
    assert.equal(pool.snapshot().leases[0]?.until, ttl * 1.5, 'heartbeat must renew the lease');
    now = ttl + 1;
    pool.tick();
    assert.equal(pool.snapshot().live, 1, 'renewed attempt remains live beyond original expiry');
    release();
    for (let turn = 0; turn < 200 && !notes.length; turn++) await new Promise<void>(resolve => setTimeout(resolve, 0));
    assert.equal(notes.length, 1, 'renewed attempt delivers once');
    assert.equal(notes[0]?.ok, true, `renewed research completes: ${JSON.stringify([...outputs])}`);
    assert.equal(notes[0]?.attempts, 1, 'renewal avoids redispatch');
    ctx.recorder.event('research-lease-renewed', { until: ttl * 1.5, now });
  } finally {
    release();
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClear;
  }
}
