import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import { mountCanvas, type Action, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import { FAKE_MESHY_GLB, FAKE_MESHY_JPEG, gen3dRecoveryFixture } from '../simkit/atelier-gen3d-recover.js';
import type { SimWorldScenario } from '../types.js';

export function gen3dWindow(root: string, locale: 'ko' | 'en' = 'ko') {
  const fixture = gen3dRecoveryFixture({ root });
  const recoveryIds: string[] = [];
  const placements: string[] = [];
  let runs = 0;
  const relay = Bun.serve({
    hostname: grant.relay.bind, port: 0,
    async fetch(request) {
      const body = request.method === 'POST' ? await request.text() : undefined;
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/grant/run') runs++;
      if (body && pathname === '/v1/grant/recover') recoveryIds.push(JSON.parse(body).request_id);
      return fixture.fetch(request.url, { method: request.method, headers: request.headers, body });
    },
  });
  const seatsPath = join(root, 'seats.json');
  writeFileSync(seatsPath, JSON.stringify({ seats: [{ ...fixture.owner, relay: relay.url.origin }] }));
  const photo = join(root, 'nurion.jpg');
  writeFileSync(photo, FAKE_MESHY_JPEG);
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
    dialog: {
      showOpenDialog: async () => ({ filePaths: [photo] }),
      showSaveDialog: async () => ({ filePath: join(root, 'demo.yaml') }),
    },
    BrowserWindow: Window, ipcMain, app: { getAppPath: () => root, getPath: () => root },
    locale: () => locale, session: () => ({ seatsPath, badges: async () => [] }),
    appCommand: async ({ id, args }: { id: string; args: Record<string, unknown> }) => {
      if (id !== 'booth.place' || typeof args.asset !== 'string') throw new Error('Unexpected command');
      placements.push(args.asset);
      return { id: 'nurion', wall: 'back' };
    },
    thumbnail: () => 'data:image/jpeg;base64,' + FAKE_MESHY_JPEG.toString('base64'),
  } as unknown as Parameters<typeof canvasWindow>[0])();
  const [handle] = ipcMain.listeners('canvas:action');
  const send = async (action: Action, ...args: unknown[]) => handle({ sender: webContents, senderFrame: mainFrame }, action, ...args);
  const card = () => frames.at(-1)!.model.cards.find(c => c.kind === 'gen3d')!;
  return {
    fixture, frames, send, card, recoveryIds, placements, get runs() { return runs; },
    async run() {
      await send('photo');
      await send('select', 'placement');
      await send('selected');
    },
    close() { relay.stop(true); fixture.close(); },
  };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-GEN3D-RECOVER-UI', title: 'Recover a paid 3D model and resume placement',
  async run(ctx) {
    const host = gen3dWindow(join(ctx.universeRoot, 'canvas-gen3d'));
    const { fixture, frames, card, placements, recoveryIds } = host;
    try {
      await host.run();
      const initial = card().state;
      const ledger = JSON.stringify(fixture.ledger());
      const cost = fixture.cost();
      fixture.meshy.state.finish = 'SUCCEEDED';
      const { document } = parseHTML('<html><body><div></div></body></html>');
      const root = document.querySelector('div')!;
      let action: Promise<unknown> | undefined;
      const render = mountCanvas(root, (...args) => { action = host.send(...args); });
      render(frames.at(-1)!);
      root.querySelector<HTMLButtonElement>('article.recoverable button')?.click();
      await action;
      render(frames.at(-1)!);
      const recovering = frames.some(f => f.model.busy && f.model.cards.some(c => c.kind === 'gen3d' && c.state === 'recovering'));
      const placed = placements.length === 1 && placements[0].endsWith('.glb') && readFileSync(placements[0]).equals(FAKE_MESHY_GLB)
        && frames.at(-1)!.model.cards.some(c => c.kind === 'placement' && c.state === 'done');
      const unchanged = cost > 0 && cost === fixture.cost() && ledger === JSON.stringify(fixture.ledger());
      const sameTask = recoveryIds.length === 1 && fixture.meshy.tasks.has(recoveryIds[0]);
      const privateId = !/request_id|requestId|poll-timeout/.test(JSON.stringify(frames))
        && !JSON.stringify(frames).includes(recoveryIds[0]) && fixture.secretFree(frames);
      const evidence = { initial, recovering, placed, unchanged, sameTask, privateId, runs: host.runs, creates: fixture.meshy.calls.creates };
      ctx.recorder.event('canvas.gen3d.recover', evidence);
      return initial === 'recoverable' && recovering && placed && unchanged && sameTask && privateId
        && host.runs === 1 && evidence.creates === 1 && card().state === 'done' && root.querySelector('article[data-id="gen3d"].done img')
        ? { ok: true } : { ok: false, reason: 'canvas-gen3d-recovery', diff: JSON.stringify(evidence) };
    } finally { host.close(); }
  },
}];
