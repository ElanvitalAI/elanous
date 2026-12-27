// One agent process that starts too slowly must not close the whole backend while another process answers.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAgent } from '../../acp/client';
import type { AcpBackendSpec } from '../../acp/backend-registry';
import { ACP_LLM_BACKENDS } from './backends';
import { AcpLlmPool, defaultPoolPolicy } from './pool';
import { makeAcpLlmProvider } from './provider';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, '..', '..', '..', 'test', 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const FAST = { maxWorkers: 2, startProbeMs: 3_000, sessionOpenMs: 3_000, stopGraceMs: 50 }; // Source: #45396 (acp-abort-honor.test.ts), the start limit of the fake peer; two processes, one of them slow
const pools: AcpLlmPool[] = [];
afterEach(async () => { await Promise.all(pools.splice(0).map(p => p.dispose())); });

/** `slow` = which starts (1 = first) never finish. */
function setup(slow: (n: number) => boolean) {
  let starts = 0;
  const base = ACP_LLM_BACKENDS.agy;
  const pool = new AcpLlmPool({ ...base, spec: async () => FAKE, mcp: { ...base.mcp, transports: [] } }, {
    createAgent: opts => { const agent = new AcpAgent(opts); if (slow(++starts)) agent.start = () => new Promise(() => {}); return agent; },
    policy: { ...defaultPoolPolicy(), ...FAST },
    env: { FAKE_ACP_LLM_STATE: mkdtempSync(join(tmpdir(), 'one-slow-start-')) }, readRssMb: async () => 100,
  });
  pools.push(pool);
  const provider = makeAcpLlmProvider('agy', { pool, installed: () => true });
  const ask = async (content = 'MARK:echo'): Promise<string> => { let out = ''; for await (const e of provider.streamChat!([{ role: 'user', content }], {})) if (e.type === 'text') out += (e as { delta: string }).delta; return out; };
  return { pool, ask };
}

test('a slow start next to a process that answered: that call fails, the next one is answered', async () => {
  const { pool, ask } = setup(n => n === 2); // not-policy: the second process is the slow one
  expect(await ask()).not.toBe('');
  const both = await Promise.allSettled([ask(), ask()]);
  expect(both.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(pool.coolingDown()).toBeNull();
  expect(await ask()).not.toBe('');
}, 20_000);

test('nothing ever started: the backend rests as before', async () => {
  const { pool, ask } = setup(() => true);
  await expect(ask()).rejects.toThrow('did not start');
  expect(pool.coolingDown()?.kind).toBe('handshake_hang');
}, 20_000);

test('a process that was only warmed has not answered: the backend rests when the next start hangs', async () => {
  const { pool, ask } = setup(n => n > 1); // not-policy: only the first process starts
  expect(await pool.warm()).toBe(true);
  const long = ask('MARK:sleep6000').catch(() => ''); // still writing when the other start is given up
  await expect(ask()).rejects.toThrow('did not start');
  expect(pool.coolingDown()?.kind).toBe('handshake_hang');
  await long;
  expect(defaultPoolPolicy().startProbeMs).toBe(20_000); // Source: #56577, 5 s was too short at load 110
}, 20_000);
