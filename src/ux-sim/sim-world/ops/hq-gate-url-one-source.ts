// Partial evidence: an already-open mail stream must not pin a formerly current gate.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHqMailClient, fileOutbox } from '../../../kit/remote-hand/hq-mail-client.js';
import { FALLBACK_HQ_MAIL_POLICY } from '../../../kit/remote-hand/hq-mail-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-GATE-URL-ONE-SOURCE',
  title: 'An open mail stream follows a changed gate source',
  async run(ctx) {
    const source = join(ctx.universeRoot, 'gate-source');
    writeFileSync(source, 'https://old.example');
    const calls: string[] = [];
    const client = createHqMailClient({
      seat: 'HAND-1',
      resolveBase: async () => readFileSync(source, 'utf8'),
      door: async () => { throw new Error('offline'); },
      outbox: fileOutbox(join(ctx.universeRoot, 'outbox.jsonl')),
      policy: () => ({ ...FALLBACK_HQ_MAIL_POLICY, keepaliveMs: 20, silenceMs: 5000, reconnectInitialMs: 10, reconnectMaxMs: 20 }),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        calls.push(new URL(String(input)).origin);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch { /* closed */ } }, { once: true });
          },
        });
        return new Response(body, { status: 200 });
      }) as typeof fetch,
    });
    const waitFor = async (predicate: () => boolean) => {
      const end = Date.now() + 1000;
      while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
      return predicate();
    };
    try {
      client.start();
      const first = await waitFor(() => calls.length > 0);
      writeFileSync(source, 'https://new.example');
      const followed = await waitFor(() => calls.includes('https://new.example'));
      const ok = first && calls[0] === 'https://old.example' && followed;
      ctx.recorder.event('mail-open-source-change', { calls, ok });
      if (!ok) return simWorldFailure(`mail stream did not follow source: ${calls.join(',')}`, 'mail stream did not follow source');
      return { ok: true };
    } finally { client.stop(); }
  },
}];
