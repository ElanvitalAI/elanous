import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { bindWorkerRegistryFront } from '../../../nexus/worker-registry/api.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const text = (x: Uint8Array | undefined) => new TextDecoder().decode(x);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52887-2',
  title: 'Worker watch SSE overflow allows Bun 1.5 ECONNRESET before headers while surfacing connection failures',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'corefix-52887-2-'));
    const store = new WorkerRegistryStore(join(dir, 'registry.db'));
    const front = bindWorkerRegistryFront(store);
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const reader = front.sseFromLastEventId(req.headers.get('last-event-id')).getReader();
        return new Response(new ReadableStream({
          async pull(c) { try { const r = await reader.read(); if (r.done) c.close(); else c.enqueue(r.value); } catch (e) { c.error(e); } },
          async cancel() { await reader.cancel(); },
        }), { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const url = `http://127.0.0.1:${server.port}/v1/worker-watch`;
    try {
      store.appendEvent({ workerId: 'ok', type: 'output' });
      store.appendEvent({ workerId: 'x'.repeat(70_000), type: 'output' });

      let output = '', overflowRes: Response | undefined, overflowCode: string | undefined;
      try {
        overflowRes = await fetch(url, { headers: { 'Last-Event-ID': '1' } });
      } catch (e) {
        overflowCode = (e as { code?: string } | null)?.code;
        if (overflowCode !== 'ECONNRESET') {
          return simWorldFailure(`unexpected fetch error on overflow: ${String(e)}`);
        }
      }
      if (overflowRes) {
        const reader = overflowRes.body!.getReader();
        try {
          for (;;) {
            const r = await reader.read();
            if (r.done) break;
            output += text(r.value);
            if (output.includes('id: 2')) break;
          }
        } catch (e) {
          const code = (e as { code?: string } | null)?.code;
          if (code !== 'ECONNRESET' && !String(e).includes('closed')) {
            return simWorldFailure(`unexpected stream error on overflow: ${String(e)}`);
          }
        }
      }
      if (output.includes('id: 2')) {
        return simWorldFailure('oversized frame id: 2 was emitted instead of terminating');
      }

      // Stop the server and verify connection refusal is NOT ECONNRESET (must not be swallowed).
      server.stop(true);
      let refusedCode: string | undefined;
      try {
        await fetch(url, { headers: { 'Last-Event-ID': '1' } });
        return simWorldFailure('fetch to stopped server unexpectedly succeeded');
      } catch (e) {
        refusedCode = (e as { code?: string } | null)?.code;
      }
      if (refusedCode !== 'ECONNREFUSED') {
        return simWorldFailure(`expected ECONNREFUSED on stopped server, got ${String(refusedCode)}`);
      }

      ctx.recorder.event('corefix-52887-2', { overflowCode: overflowCode ?? 'stream-ended', refusedCode });
      return { ok: true };
    } finally {
      server.stop(true);
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
