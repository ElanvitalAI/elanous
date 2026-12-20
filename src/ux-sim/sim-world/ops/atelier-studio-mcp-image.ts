import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario } from '../types.js';

const entry = resolve(import.meta.dir, '../../../../apps/desktop/src/studio-mcp/entry.ts');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFTkAAAAASUVORK5CYII=';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-STUDIO-MCP-IMAGE',
  title: 'Studio image writes a workspace PNG and reports remaining seat credit',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'workshop');
    await mkdir(cwd);
    const seatsPath = join(ctx.universeRoot, 'seats.json');
    const token = crypto.randomUUID();
    const calls: string[] = [];
    let failure: 'relay' | 'runner' | undefined;
    const relay = Bun.serve({
      hostname: '127.0.0.1', port: simkitPorts()[ctx.seed - 1],
      async fetch(request) {
        const route = request.method + ' ' + new URL(request.url).pathname;
        calls.push(route);
        if (request.headers.get('authorization') !== 'Bearer ' + token) return new Response(null, { status: 401 });
        if (route === 'GET /v1/grant/me') return Response.json({ badge: { left: '$2.75' } });
        if (route === 'POST /llm/openai/v1/images' && (await request.json()).prompt === 'A red kite') {
          if (failure === 'relay') return new Response('synthetic failure', { status: 503 });
          return Response.json({ data: [{ b64_json: failure === 'runner' ? Buffer.from('not a PNG').toString('base64') : png }], usage: { cost: 0.05 } });
        }
        return new Response(null, { status: 400 });
      },
    });
    try {
      const seat = { relay: relay.url.origin, grant: 'fixture', seat: 'student', jobs: [], llm: {}, token };
      async function call(prompt: string, out_dir = 'art') {
        const requests = [
          { id: 1, method: 'initialize' }, { method: 'notifications/initialized' },
          { id: 2, method: 'tools/list' },
          { id: 3, method: 'tools/call', params: { name: 'image', arguments: { prompt, out_dir } } },
        ];
        const child = Bun.spawn([process.execPath, entry, '--seats', seatsPath], {
          cwd, env: { HOME: ctx.universeRoot, ELANOUS_CONFIG_DIR: ctx.universeRoot },
          stdin: new Blob(requests.map(r => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n')),
          stdout: 'pipe', stderr: 'pipe',
        });
        const [stdout, stderr, status] = await Promise.all([
          new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ]);
        assert.equal((stdout + stderr).includes(token), false);
        assert.equal(status, 0);
        const replies = stdout.trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(replies.map(r => r.id), [1, 2, 3]);
        assert.equal(replies[0].result.serverInfo.name, 'elanous-studio');
        const image = replies[1].result.tools.find((t: { name: string }) => t.name === 'image');
        assert.deepEqual(image.inputSchema.required, ['prompt']);
        return replies[2].result.structuredContent;
      }

      assert.equal((await call('A red kite')).code, 'no-credit');
      await writeFile(seatsPath, JSON.stringify({ seats: [{ ...seat, until: '2000-01-01T00:00:00Z' }] }));
      assert.equal((await call('A red kite')).code, 'seat-ended');
      await writeFile(seatsPath, JSON.stringify({ seats: [seat] }));
      assert.equal((await call('')).code, 'bad-prompt');
      assert.equal((await call('A red kite', '../outside')).code, 'bad-path');
      assert.deepEqual(calls, []);
      ctx.recorder.event('E1', { refusals: 4, relayCalls: calls.length });

      const result = await call('A red kite');
      assert.deepEqual(calls, ['POST /llm/openai/v1/images', 'GET /v1/grant/me']);
      ctx.recorder.event('U1', { transport: 'stdio', relayCalls: calls.length });
      assert.equal(result.left, '$2.75');
      assert.equal(result.png_path, join(await realpath(cwd), 'art', 'image.png'));
      assert.deepEqual(await readFile(result.png_path), Buffer.from(png, 'base64'));
      ctx.recorder.event('C1', { left: result.left, file: 'art/image.png' });
      failure = 'relay';
      calls.length = 0;
      assert.equal((await call('A red kite', 'relay-failure')).code, 'engine-unavailable');
      assert.deepEqual(calls, ['POST /llm/openai/v1/images']);
      failure = 'runner';
      calls.length = 0;
      assert.equal((await call('A red kite', 'runner-failure')).code, 'engine-unavailable');
      assert.deepEqual(calls, ['POST /llm/openai/v1/images']);
      await assert.rejects(readFile(join(cwd, 'runner-failure', 'image.png')), { code: 'ENOENT' });
      ctx.recorder.event('image-failures', { relay: 'engine-unavailable', runner: 'engine-unavailable', invalidPngRemoved: true });
      return { ok: true };
    } finally {
      relay.stop(true);
    }
  },
}];
