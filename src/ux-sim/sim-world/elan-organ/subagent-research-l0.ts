import assert from 'node:assert/strict';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { createFleetPool, loadFleetPoolPolicy, type PoolNotification } from '../../../worker/fleet-pool.js';
import { createResearchL0Runner, researchL0Envelope } from '../../../worker/fleet-research-l0.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';

const source = 'https://example.org/research';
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
      ctx.recorder.event('research-receipt', { note, row });
      return { ok: true };
    } finally {
      setTestStateRoot(previous ?? null);
      if (previousMode === undefined) delete process.env.ELANOUS_LLM_MODE;
      else process.env.ELANOUS_LLM_MODE = previousMode;
    }
  },
}));
