// 12-31: 60 cells of the green line waited for a person although nobody had read them. The reader's process loaded every conversation of the person's store first and ran
// into the limit of its first question. The shipped reader, pool and policy; the process is made up: slow with the person's store, quick with one of its own.
import assert from 'node:assert/strict';
import { readerProvider } from '../../../kit/grid/ask-reader.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { acpLlmPoolFor, disposeAcpLlmPools } from '../../../llm/acp-llm/pool-registry.js';
import { defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import type { SimWorldScenario } from '../types.js';

const LIMIT = 150, QUICK = 1, SLOW = 5_000; // not-policy: scene clock
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'READER-OPENS-IN-ITS-OWN-STORE', title: 'A reader of a new process opens its first question within the limit, because it does not load the store of the person', async run() {
  const real = ACP_LLM_BACKENDS.agy.spec, stores: string[] = [];
  const fresh = async () => { await disposeAcpLlmPools(); stores.length = 0;
    return acpLlmPoolFor('agy', { policy: { ...defaultPoolPolicy(), maxWorkers: 2, sessionOpenMs: LIMIT }, createAgent: (o: { backendSpec?: { args: readonly string[] } }) => {
      const store = o.backendSpec!.args.find(a => a.startsWith('--app_data_dir=')) ?? ''; stores.push(store);
      return { alive: true, pid: null, start: async () => {}, stop: async () => {}, closeSession: async () => {}, newSession: async () => { await Bun.sleep(store ? QUICK : SLOW); return 's'; }, whenExited: () => new Promise(() => {}) };
    } } as never); };
  const open = async (): Promise<string> => { try { const lease = await acpLlmPoolFor('agy').lease(); return (await lease.openSession({} as never, 'k')).sessionId; } catch (e) { return String((e as Error).message); } };
  const asked: string[] = [], deps = { provider: (p: string, m: string) => { asked.push(`${p}/${m}`); return {}; } };
  try {
    (ACP_LLM_BACKENDS.agy as { spec: unknown }).spec = async () => ({ id: 'agy', command: 'true', args: ['acp'] });
    await fresh(); readerProvider(deps, { provider: 'agy', modelId: 'm' });
    assert.equal(await open(), 's', 'the first question of a new process'); assert.match(stores[0]!, /^--app_data_dir=antigravity-oneoff-\d{4}-\d{2}-\d{2}$/u);
    // Another maker's question touches no store, and a process that already talks in the person's store stays there: its conversations go on.
    await fresh(); readerProvider(deps, { provider: 'codex', modelId: 'n' }); assert.match(await open(), /did not start within/u);
    readerProvider(deps, { provider: 'agy', modelId: 'm' }); await open(); assert.deepEqual([...new Set(stores)], ['']);
    assert.deepEqual(asked, ['agy/m', 'codex/n', 'agy/m']);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the reader of a new process loads the store of the person', diff: String((error as Error)?.stack ?? error).slice(0, 1200) }; }
  finally { (ACP_LLM_BACKENDS.agy as { spec: unknown }).spec = real; await disposeAcpLlmPools(); }
} }];
