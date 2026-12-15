import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import { mountCanvas, type Action, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import config from '../../../../graphs/policies/atelier-canvas.yaml';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import { recoveryFixture } from '../simkit/atelier-video-recover.js';
import type { SimWorldScenario } from '../types.js';

export function recoveryWindow(root: string, locale: 'ko' | 'en' = 'ko') {
  const fixture = recoveryFixture('cap', { root });
  let runRequests = 0;
  const recoveryIds: string[] = [];
  const relay = Bun.serve({
    hostname: grant.relay.bind, port: 0,
    async fetch(request) {
      const body = request.method === 'POST' ? await request.text() : undefined;
      const { pathname } = new URL(request.url);
      if (body && pathname === '/v1/grant/run') runRequests++;
      if (body && pathname === '/v1/grant/recover') recoveryIds.push(JSON.parse(body).request_id);
      return fixture.fetch(request.url, {
        method: request.method, headers: request.headers,
        body,
      });
    },
  });
  const seatsPath = join(root, 'seats.json');
  writeFileSync(seatsPath, JSON.stringify({ seats: [{ ...fixture.owner, relay: relay.url.origin }] }));
  const png_path = join(root, 'render.png');
  writeFileSync(png_path, Buffer.from(fixture.input.image_b64, 'base64'));
  const frames: Snapshot[] = [];
  const ipcMain = new EventEmitter();
  const mainFrame = { url: '' };
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame, setWindowOpenHandler() {},
    send(_: string, frame: Snapshot) { frames.push(structuredClone(frame)); },
  });
  class Window extends EventEmitter {
    webContents = webContents;
    isDestroyed() { return false; }
    async loadFile(path: string) { mainFrame.url = pathToFileURL(path).href; }
  }
  canvasWindow({
    dialog: { showSaveDialog: async () => ({ filePath: join(root, 'demo.yaml') }) },
    BrowserWindow: Window, ipcMain, app: { getAppPath: () => root, getPath: () => root },
    locale: () => locale, session: () => ({ seatsPath, badges: async () => [] }),
    appCommand: async () => ({ png_path }), thumbnail: () => 'data:image/png;base64,' + fixture.input.image_b64,
  } as unknown as Parameters<typeof canvasWindow>[0])();
  const [handle] = ipcMain.listeners('canvas:action');
  const send = async (action: Action, ...args: unknown[]) => handle({ sender: webContents, senderFrame: mainFrame }, action, ...args);
  const card = () => frames.at(-1)!.model.cards.find(c => c.kind === 'video')!;
  return {
    fixture, frames, send, card, recoveryIds, get runRequests() { return runRequests; },
    async run() {
      await send('input', 'Nurion');
      await send('disconnect', 'panel', 'render');
      await send('select', 'video');
      await send('selected');
    },
    close() { relay.stop(true); fixture.close(); },
  };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-VIDEO-RECOVER-UI', title: 'Recover a billed canvas video without another submission',
  async run(ctx) {
    const host = recoveryWindow(join(ctx.universeRoot, 'canvas-recovery'));
    const { fixture, card, frames } = host;
    try {
      await host.run();
      const initial = card().state;
      const ledger = JSON.stringify(fixture.ledger());
      const cost = fixture.cost();
      fixture.calls.status = 'completed';
      const { document } = parseHTML('<html><body><div></div></body></html>');
      const root = document.querySelector('div')!;
      let action: Promise<unknown> | undefined;
      const render = mountCanvas(root, (...args) => { action = host.send(...args); });
      render(frames.at(-1)!);
      root.querySelector<HTMLButtonElement>('article.recoverable button')?.click();
      await action;
      render(frames.at(-1)!);
      const preview = root.querySelector('article[data-id="video"].done img');
      const recovering = frames.some(f => f.model.busy && f.model.cards.some(c => c.state === 'recovering'));
      const path = card().output?.path;
      const saved = path?.endsWith('.mp4') && readFileSync(join(fixture.root, config.output_folder, path), 'utf8') === 'fixture movie';
      const unchanged = cost > 0 && cost === fixture.cost() && ledger === JSON.stringify(fixture.ledger());
      const privateId = !/request_id|requestId|"req"|poll-timeout/.test(JSON.stringify(frames));
      ctx.recorder.event('canvas.video.recover', { initial, recovering, saved, unchanged, privateId, submits: fixture.calls.submits });
      return initial === 'recoverable' && recovering && card().state === 'done' && saved && preview &&
        unchanged && privateId && fixture.calls.submits === 1 && fixture.secretFree(frames)
        ? { ok: true } : { ok: false, reason: 'canvas-recovery', diff: JSON.stringify({ initial, recovering, saved, unchanged, privateId, final: card().state }) };
    } finally { host.close(); }
  },
}];
