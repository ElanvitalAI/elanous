// NEXUS-TAILNET-LOOPBACK-GATE — the passThrough gate carries a WebSocket upgrade to the front-door handler
// (ACP / voice WS through Tailscale HTTPS Serve) and still guards the protected routes.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetTailnetPolicyCache, startTailnetAccess, tailnetPolicyHasLoopbackGate } from './tailnet-auth.js';

function freePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}

test('passThrough gate upgrades a WebSocket on an unlisted route and echoes through the front-door handler', async () => {
  const port = freePort();
  const gate = startTailnetAccess(
    { listen: { host: '127.0.0.1', port, passThrough: true }, routes: [{ method: 'GET', path: '/hq/q', logins: ['reader@example.test'] }] },
    async () => new Response('dispatched'),
    {
      async fetch(req, server) {
        const srv = server as { upgrade(req: Request): boolean };
        if (new URL(req.url).pathname === '/v1/acp' && srv.upgrade(req)) return undefined;
        return new Response('front', { status: 200 });
      },
      websocket: { message(ws: { send(m: string): void }, message: string) { ws.send(`echo:${message}`); } },
    },
  );
  try {
    const reply = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/acp`);
      const timer = setTimeout(() => reject(new Error('ws timeout')), 5000);
      ws.onopen = () => ws.send('ping');
      ws.onmessage = (event) => { clearTimeout(timer); resolve(String(event.data)); ws.close(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('ws error')); };
    });
    expect(reply).toBe('echo:ping');
    expect((await fetch(`http://127.0.0.1:${port}/v1/projects`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/hq/q`)).status).toBe(403);
    const granted = await fetch(`http://127.0.0.1:${port}/hq/q`, { headers: { 'tailscale-user-login': 'reader@example.test' } });
    expect(await granted.text()).toBe('dispatched');
  } finally {
    gate.stop(true);
  }
});

test('a listen gate refuses a non-loopback host', () => {
  expect(() => startTailnetAccess(
    { listen: { host: '0.0.0.0', port: 1 }, routes: [] }, async () => undefined)).toThrow();
});

test('the loopback-gate verdict is cached per policy path and can be reset when the file is rewritten', () => {
  const dir = mkdtempSync('/tmp/ntl-cache-');
  const path = join(dir, 'policy.yaml');
  const grant = "routes: [{ method: GET, path: /hq/q, logins: ['r@example.test'] }]\n";
  try {
    writeFileSync(path, `socket: ${join(dir, 's.sock')}\n${grant}`);
    expect(tailnetPolicyHasLoopbackGate(path)).toBe(false);
    writeFileSync(path, `listen: { host: 127.0.0.1, port: 31999 }\n${grant}`);
    expect(tailnetPolicyHasLoopbackGate(path)).toBe(false); // cached: policy changes need a restart
    resetTailnetPolicyCache();
    expect(tailnetPolicyHasLoopbackGate(path)).toBe(true);
  } finally {
    resetTailnetPolicyCache();
    rmSync(dir, { recursive: true, force: true });
  }
});
