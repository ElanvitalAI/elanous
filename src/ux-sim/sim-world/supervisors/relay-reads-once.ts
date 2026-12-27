// RELAY-READS-ONCE (12-25, HQ at load 100): 40 Gemini workers each read the whole process list after every answer and each ran the
// vendor's status command every 15 minutes, which outlived our wait. Also: an answer whose end never comes, and a line that comes after a cancel.
import { fileURLToPath } from 'node:url';
import { sharedAuth } from '../../../acp/client.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy, sharedRead } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import type { SimWorldScenario } from '../types.js';

const FAKE = fileURLToPath(new URL('../../../../test/fixtures/fake-acp-llm-server.ts', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'relay-reads-once',
  title: 'Answers that end close together share one process list and one sign-in check, and a broken answer does not reach the next one',
  async run(ctx) {
    let clock = 0, lists = 0, fail = false;
    const list = sharedRead(async () => { lists++; return fail ? null : `list ${lists}`; }, 10_000, () => clock);
    const together = await Promise.all(Array.from({ length: 40 }, () => list()));
    clock = 9_999; const near = await list(); clock = 10_000; const later = await list();
    fail = true; clock = 20_000; const failed = await list(); fail = false; const again = await list();

    let checks = 0; let release: (s: 'authenticated') => void = () => {};
    const slow = (): Promise<'authenticated'> => { checks++; return new Promise(r => { release = r; }); };
    const key = `scene-${ctx.seed ?? 0}-${ctx.universeRoot}`, all = Array.from({ length: 40 }, () => sharedAuth(key, 900_000, slow as never, () => clock));
    const running = checks; release('authenticated'); const states = await Promise.all(all);
    await sharedAuth(key, 900_000, slow as never, () => clock); const kept = checks;
    const afterFailure = sharedAuth(key, 0, (async () => { checks++; return 'unauthenticated'; }) as never, () => clock + 1);
    const fresh = await afterFailure;

    const pool = new AcpLlmPool({ ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'fake-acp-llm', label: 'Fake ACP server', command: process.execPath, args: [FAKE], npmPackage: '', npmVersion: '', transport: 'acp' }) },
      { policy: { ...defaultPoolPolicy(16 * 1024 ** 3), maxWorkers: 1, sessionOpenMs: 5_000, answerMs: 5_000 }, cwd: ctx.universeRoot, env: { FAKE_ACP_LLM_FLAVOR: 'agy' }, readRssMb: async () => 100 });
    const provider = makeAcpLlmProvider('agy', { pool, installed: () => true });
    const ask = async (content: string, opts: object = {}, cut?: AbortController): Promise<{ text: string; error: string | null }> => {
      let text = '';
      try { for await (const e of provider.streamChat!([{ role: 'user', content }], opts)) if (e.type === 'text') { text += e.delta; cut?.abort(); } return { text, error: null }; }
      catch (e) { return { text, error: (e as { kind?: string }).kind ?? String(e) }; }
    };
    try {
      const noEnd = await ask('MARK:no-end', { streamTotalTimeoutMs: 1_500 });
      const next = await ask('MARK:echo after no end');
      const cut = new AbortController();
      await ask('MARK:late-cancel', { signal: cut.signal }, cut);
      const clean = await ask('MARK:echo after cancel');
      const out = {
        oneList: lists === 4 && new Set(together).size === 1 && near === 'list 1' && later === 'list 2', failedReadNotKept: failed === null && again === 'list 4',
        oneCheck: running === 1 && states.every(s => s === 'authenticated'), checkKept: kept === 1, failedPromptAsksAnew: fresh === 'unauthenticated' && checks === 2,
        noEndIsNamed: noEnd.error === 'timeout', nextAnswers: next.error === null && next.text.startsWith('{'), lateLineStaysOut: clean.error === null && clean.text.startsWith('{') && clean.text.endsWith('}'),
      };
      ctx.recorder.event('relay-reads-once', out);
      return Object.values(out).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ out, noEnd, next, clean, lists, checks }) };
    } finally { await pool.dispose(); }
  },
}];
