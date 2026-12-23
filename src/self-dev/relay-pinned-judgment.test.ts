// SIM — 12-22 13:44: three runs pinned to HQ's relay finished their code, failed the first gate, and died because the rework judgment
// went to the reviewer's API (`openrouter`, no key on that host → 401). Real entry: the default seams of a run, a local relay, no other network.
import { afterEach, expect, test } from 'bun:test';
import { setUserConfigOverlay } from '../user-config.js';
import { buildDefaultSelfImplementSeams, planDevPipeline } from './dev-pipeline.js';

const KEYS = ['ELANOUS_LLM_MODEL', 'ELANOUS_BRAIN_RELAY_URL', 'ELANOUS_BRAIN_RELAY_TOKEN', 'ELANOUS_LLM_MODE'] as const;
const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setUserConfigOverlay(null);
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

async function run(model: string, provider = 'openrouter') {
  const hosts: string[] = [], relay = 'relay.test.invalid';
  process.env.ELANOUS_LLM_MODE = 'real'; // the fetch below is the fake
  process.env.ELANOUS_LLM_MODEL = model;
  process.env.ELANOUS_BRAIN_RELAY_URL = `http://${relay}`;
  process.env.ELANOUS_BRAIN_RELAY_TOKEN = 'synthetic';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const host = new URL(input instanceof Request ? input.url : String(input)).hostname;
    hosts.push(host);
    return host === relay
      ? new Response('{"admitted":{"backend":"agy"}}\n{"event":{"type":"text","delta":"CONTINUE"}}\n{"done":true}\n', { headers: { 'content-type': 'application/x-ndjson' } })
      : new Response('{"error":{"message":"User not found.","code":401}}', { status: 401 });
  }) as typeof fetch;
  setUserConfigOverlay(c => ({ ...c, llm: { ...c.llm, provider, apiKey: 'synthetic' }, roleLlm: {} }) as never);
  const seams = await buildDefaultSelfImplementSeams(planDevPipeline({ input: { text: 'x' } }), { toolReviewerRate: 0 });
  const out: string[] = [];
  for (const call of [seams.elaborateCallLLM, seams.classifyCallLLM, seams.judgmentCallLLM]) {
    out.push(await call!({ prompt: 'p' } as never).then(String, e => `failed: ${e instanceof Error ? e.message : e}`));
  }
  return { out, hosts: [...new Set(hosts)] };
}

test('pinned to the relay: preparation and rework judgment answer from it · the reviewer API is never called', async () => {
  const r = await run('hq:claude');
  expect(r.out).toEqual(['CONTINUE', 'CONTINUE', 'CONTINUE']);
  expect(r.hosts).toEqual(['relay.test.invalid']);
}, 60_000);

test('pinned to the relay on a host whose own provider the brain door does not supply: the same', async () => {
  const r = await run('hq:claude', 'gemini');
  expect(r.out).toEqual(['CONTINUE', 'CONTINUE', 'CONTINUE']);
  expect(r.hosts).toEqual(['relay.test.invalid']);
}, 60_000);
