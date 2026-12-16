import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { mountCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import type { SimWorldScenario } from '../types.js';
import { gen3dWindow } from './atelier-gen3d-recover-ui.js';
import { recoveryWindow } from './atelier-video-recover-ui.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-RECOVER-REFUSAL-STATES', title: 'Final recovery refusals for paid video and 3D cards',
  async run(ctx) {
    for (const [code, status, state, title, chip] of [
      ['recover-exhausted', 429, 'exhausted', 'No more tries left', 'Limit reached'],
      ['recover-unsupported', 409, 'unsupported', 'Not supported by this engine', 'Not supported'],
      ['recover-expired', 410, 'expired', 'Recovery period has ended', 'Expired'],
    ] as const) {
      for (const open of [recoveryWindow, gen3dWindow]) {
        const host = open(join(ctx.universeRoot, code, open.name), 'en');
        const { fixture, card, frames } = host;
        try {
          await host.run();
          const cost = fixture.cost();
          const relay = fixture.fetch;
          fixture.fetch = (url, init) => url.endsWith('/v1/grant/recover')
            ? Promise.resolve(Response.json({ error: { code } }, { status })) : relay(url, init);
          const { document } = parseHTML('<html><body><div></div></body></html>');
          const root = document.querySelector('div')!;
          let action: Promise<unknown> | undefined;
          const render = mountCanvas(root, (...args) => { action = host.send(...args); });
          const selector = `article[data-id="${card().id}"]`;
          render(frames.at(-1)!);
          root.querySelector<HTMLButtonElement>(selector + '.recoverable button')?.click();
          await action;
          render(frames.at(-1)!);
          const box = root.querySelector(selector);
          const submits = 'calls' in fixture ? fixture.calls.submits : fixture.meshy.calls.creates;
          const locked = box?.querySelector('.recover-box')?.textContent === title
            && box.querySelector('.recover-chip')?.textContent === chip && !box.querySelector('button');
          const evidence = { kind: card().kind, code, state: card().state, locked, submits,
            requests: host.recoveryIds.length, unchanged: cost > 0 && cost === fixture.cost() };
          ctx.recorder.event('canvas.recover.refused', evidence);
          if (!locked || card().state !== state || submits !== 1 || evidence.requests !== 1 || !evidence.unchanged) {
            return { ok: false, reason: 'recovery-refusal', diff: JSON.stringify(evidence) };
          }
        } finally { host.close(); }
      }
    }
    return { ok: true };
  },
}];
