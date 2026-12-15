import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, input } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { canvasRunDocument } from '../../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import { studioSeatContext } from '../../../kit/studio-mcp/weave-capabilities.js';
import { runStudioWeave } from '../../../kit/studio-mcp/weave-run.js';
import type { SimWorldScenario } from '../types.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const glb = Buffer.from('glTF\u0002\0\0\0\x30\0\0\0\u001c\0\0\0JSON{"asset":{"version":"2.0"}} ');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WEAVE-CANVAS-RUN',
  title: 'Seat generation, cancellation, selected retry and credit refusal',
  async run(ctx) {
    const failures: string[] = [];
    function check(name: string, actual: unknown, expected: unknown) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    }
    const dir = mkdtempSync(join(tmpdir(), 'canvas-sim-'));
    const seats = join(dir, 'seats.json');
    const released = Promise.withResolvers<void>();
    const controller = new AbortController();
    const model = createCanvas();
    const events: string[] = [];
    const prompt = 'nurion ' + ctx.seed;
    let images = 0, jobs = 0, held = 0;
    const relay = Bun.serve({
      hostname: grant.relay.bind, port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/images')) {
          images++;
          check('prompt', (await request.json() as { prompt: string }).prompt, prompt);
          return Response.json({ data: [{ b64_json: png }] });
        }
        if (url.pathname.endsWith('/me')) return Response.json({ badge: { left: '$1' } });
        if (url.pathname.endsWith('/run')) {
          const body = await request.json() as { input: { image_b64: string } };
          check('PNG passed to 3D', body.input.image_b64, png);
          if (++jobs === 1) {
            check('running', events, ['image.running', 'image.done', 'gen3d.running']);
            held++;
            request.signal.addEventListener('abort', () => { held--; released.resolve(); }, { once: true });
            controller.abort();
            await Promise.race([released.promise, Bun.sleep(studio.app_bridge.poll_ms)]);
            return new Response(null);
          }
          return Response.json({ output: { modelUrl: new URL('/result', url).href } });
        }
        if (url.pathname === '/result') return new Response(glb);
        return Response.error();
      },
    });
    try {
      writeFileSync(seats, JSON.stringify({ seats: [{ relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id] }] }));
      input(model, prompt);
      const execute = (selectedOnly: boolean, signal: AbortSignal) => runStudioWeave({
        ...canvasRunDocument(model, { selectedOnly }), root: dir, signal,
        ctxFor: studioSeatContext(dir, seats, 'ko'),
        onCard(id, card) { events.push(id + '.' + card.state); },
      });
      const first = await execute(false, controller.signal);
      if (held) await Promise.race([released.promise, Bun.sleep(studio.app_bridge.poll_ms)]);
      check('stop and release', [first.cards.gen3d?.state, images, jobs, held], ['stopped', 1, 1, 0]);
      const ledger = join(dir, 'graph-runs', 'canvas');
      const record = readdirSync(ledger).find(name => name.endsWith('.json'))!;
      check('ledger', JSON.parse(readFileSync(join(ledger, record), 'utf8')).path.slice(0, 2), ['image', 'gen3d']);
      const path = String(first.cards.image.result?.png_path);
      check('PNG', readFileSync(path, 'base64'), png);
      Object.assign(model.cards.find(c => c.id === 'image')!, { state: 'done', output: { path } });
      model.selected = 'gen3d';
      const retry = await execute(true, new AbortController().signal);
      check('selected', [Object.keys(retry.cards), retry.cards.gen3d.state, images, jobs], [['gen3d'], 'done', 1, 2]);
      check('GLB', readFileSync(String(retry.cards.gen3d.result?.glb_path)).equals(glb), true);
      writeFileSync(seats, JSON.stringify({ seats: [] }));
      const empty = await execute(false, new AbortController().signal);
      check('refusal', [empty.cards.image.state, empty.cards.image.reason, Object.keys(empty.cards), jobs],
        ['failed', studio.image.refusals['no-credit'].ko, ['image'], 2]);
      return failures.length ? { ok: false, diff: failures.join(', ') } : { ok: true };
    } finally {
      released.resolve();
      await relay.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
