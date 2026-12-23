import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REDFIX-48973-1',
  title: 'OS network-zero sandbox keeps 127.0.0.1 loopback reachable for local bridge scenes',
  async run() {
    const srv = createServer((_req, res) => { res.end('ok'); });
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'ok');
      return { ok: true };
    } finally {
      srv.close();
    }
  },
}];
