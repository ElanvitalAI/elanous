import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { mountCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import { FAKE_MESHY_JPEG, gen3dRecoveryFixture } from '../simkit/atelier-gen3d-recover.js';
import { recoveryFixture } from '../simkit/atelier-video-recover.js';
import type { SimWorldScenario } from '../types.js';
import { openPersistCanvasWindow } from './atelier-recover-handle-persist.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-RECOVER-REFUSAL-PERSIST',
  title: 'Reopen a refused paid card without offering another recovery',
  async run(ctx) {
    for (const [kind, locale, state, status, title] of [
      ['video', 'ko', 'exhausted', 429, 'canvas.recoverExhausted'],
      ['video', 'ko', 'unsupported', 409, 'canvas.recoverUnsupported'],
      ['video', 'ko', 'expired', 410, 'canvas.recoverExpired'],
      ['gen3d', 'en', 'exhausted', 429, 'canvas.recoverExhausted'],
      ['gen3d', 'en', 'expired', 410, 'canvas.recoverExpired'],
      ['gen3d', 'en', 'unsupported', 409, 'canvas.recoverUnsupported'],
    ] as const) {
      const root = join(ctx.universeRoot, kind, state);
      const fixture = kind === 'video' ? recoveryFixture('cap', { root }) : gen3dRecoveryFixture({ root });
      let requests = 0;
      let runs = 0;
      const relay = Bun.serve({
        hostname: grant.relay.bind, port: 0,
        async fetch(request) {
          const { pathname } = new URL(request.url);
          if (pathname === '/v1/grant/recover') {
            requests++;
            return Response.json({ error: { code: 'recover-' + state } }, { status });
          }
          if (pathname === '/v1/grant/run') runs++;
          const body = request.method === 'POST' ? await request.text() : undefined;
          return fixture.fetch(request.url, { method: request.method, headers: request.headers, body });
        },
      });
      const seatsPath = join(root, 'seats.json');
      const photo = join(root, 'nurion.jpg');
      const png_path = join(root, 'render.png');
      const open = () => openPersistCanvasWindow({
        appPath: root, userData: root, seatsPath, locale, dialog: { open: photo },
        appCommand: async () => ({ png_path }),
        thumbnail: () => 'data:image/jpeg;base64,' + FAKE_MESHY_JPEG.toString('base64'),
      });
      let win: ReturnType<typeof open> | undefined;
      try {
        writeFileSync(seatsPath, JSON.stringify({ seats: [{ ...fixture.owner, relay: relay.url.origin }] }));
        if ('calls' in fixture) writeFileSync(png_path, Buffer.from(fixture.input.image_b64, 'base64'));
        else writeFileSync(photo, FAKE_MESHY_JPEG);
        win = open();
        await win.send('init');
        if (kind === 'video') {
          await win.send('input', 'Nurion');
          await win.send('disconnect', 'panel', 'render');
        } else await win.send('photo');
        await win.send('select', kind);
        await win.send('selected');
        const initial = win.card(kind).state;
        const cost = fixture.cost();
        await win.send('recover', kind);
        const refused = win.card(kind).state;
        const before = requests;
        win.close();
        const detached = win.listenerCount() === 0;
        win = open();
        await win.send('init');
        const reopened = win.card(kind).state;
        const node = parseHTML('<div></div>').document.querySelector('div')!;
        mountCanvas(node, () => {})(win.frames.at(-1)!);
        const box = node.querySelector('article[data-id="' + kind + '"]');
        const locked = box?.querySelector('.recover-box')?.textContent === t(locale, title) && !box.querySelector('button');
        await win.send('recover', kind);
        const submits = 'calls' in fixture ? fixture.calls.submits : fixture.meshy.calls.creates;
        const unchanged = cost > 0 && fixture.cost() === cost;
        const evidence = { kind, initial, refused, detached, reopened, locked, runs, submits, unchanged, before, newRequests: requests - before };
        ctx.recorder.event('canvas.recover.refusal.persist', evidence);
        if (initial !== 'recoverable' || refused !== state || !detached || reopened !== state || !locked
          || runs !== 1 || submits !== 1 || !unchanged || before !== 1 || requests !== before) {
          return { ok: false, reason: 'refusal-persist', diff: JSON.stringify(evidence) };
        }
      } finally {
        win?.close();
        relay.stop(true);
        fixture.close();
      }
    }
    return { ok: true };
  },
}];
