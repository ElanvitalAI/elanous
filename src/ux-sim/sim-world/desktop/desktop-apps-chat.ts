// DESKTOP-APPS-FIND-RUN PR3 — «Open Photo Booth» in a chat (DESKTOP-SHELL-REDESIGN §5h ⑤). Sim over the REAL `app_card` tool
// (src/nexus/apps/app-card-tool.ts — what the daemon dispatches when the model calls it), the REAL chat runtime that turns a
// tool answer into blocks (apps/pwa/src/lib/chat-runtime.ts pushToolCards), and the REAL run route + page flow.
// Done-when: the tool answers one structured card for «photo booth» (no regex on the words · the model chose the tool).
// Done-when: the chat runtime turns the answer into exactly one `app_card` block; the raw output is not a text block.
// Done-when: Run from the card asks the one line first; Allow installs it and the chat page gets the open request.
// Done-when: asking again shows the card as installed (one click · no confirm) · an unknown name answers one clear line.
import { join } from 'node:path';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createAppCatalogStore } from '../../../nexus/apps/app-catalog.js';
import { dispatchAppCard } from '../../../nexus/apps/app-card-tool.js';
import { pushToolCards, type ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { openAppInCell, runApp } from '../../../../apps/pwa/src/lib/apps-client.js';
import { cellLayoutPolicy, takeAppOpenRequest } from '../../../../apps/pwa/src/lib/cell-layout.js';
import type { SimWorldScenario } from '../types.js';

const OWNER = 'sim-owner';
const PHOTO_BOOTH = {
  id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor',
  description: 'Take a photo, pick a frame, save it to this project.',
  permissions: ['camera', 'project.files:write'], entry: 'https://photo-booth--kd.elanous.app/', version: '1.0.0',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-APPS-CHAT',
  title: 'Chat «Open Photo Booth» → an app card with Run → confirm once → the app opens in a cell',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const instanceRoot = join(ctx.universeRoot, 'instance');
    const client = {
      async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
        const headers = new Headers(init?.headers);
        headers.set('authorization', `Bearer ${OWNER}`);
        const res = await routeRequest(new Request(`http://nexus.sim${path}`, { ...init, headers }),
          { metaApi: { bearerToken: OWNER, noAuth: false }, appCatalogRoot: instanceRoot } as NexusHttpServerOpts, {} as never, null, createDevProxyRuntimeRef());
        return res ?? new Response(null, { status: 404 });
      },
    };
    const memory = new Map<string, string>();
    const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };
    createAppCatalogStore(instanceRoot).addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest: PHOTO_BOOTH });

    // 1 · the model calls app_card({ name: 'Photo Booth' }) → the chat runtime makes the blocks.
    const answer = dispatchAppCard({ name: 'Photo Booth' }, instanceRoot);
    const blocks: ChatBlock[] = [];
    pushToolCards(blocks, answer);
    const cards = blocks.filter((b): b is Extract<ChatBlock, { kind: 'app_card' }> => b.kind === 'app_card');
    check('the tool answer becomes one app card block, no raw text block',
      { cards: cards.map((b) => [b.app.id, b.app.publisher, b.app.needsConsent]), texts: blocks.filter((b) => b.kind === 'text').length },
      { cards: [['photo-booth', 'Instructor · KD class', true]], texts: 0 });

    // 2 · Run from the card: the one line first, then Allow → installed → the chat page is asked to open it.
    const card = cards[0]!.app;
    const first = await runApp(client, card.id, null);
    check('Run asks the one line first', first.kind === 'consent' ? first.consent : first.kind, 'Uses: camera, files in this project');
    const accepted = await runApp(client, card.id, card.consentKey);
    const went: string[] = [];
    if (accepted.kind === 'opened') openAppInCell(accepted.open, accepted.app.permissions, { storage, projectId: null, go: (u) => went.push(u) });
    check('Allow installs it and the chat page gets the open request', { kind: accepted.kind, went, request: takeAppOpenRequest(storage, cellLayoutPolicy(), null) },
      { kind: 'opened', went: ['/app/chat/'], request: { id: 'photo-booth', name: 'Photo Booth', entry: PHOTO_BOOTH.entry, allow: ['camera'] } });

    // 3 · asked again: installed (one click) · an unknown name: one clear line, no card.
    const again = dispatchAppCard({ name: 'photo booth' }, instanceRoot);
    const blocksAgain: ChatBlock[] = [];
    pushToolCards(blocksAgain, again);
    const unknown = dispatchAppCard({ name: 'Spreadsheet Wizard' }, instanceRoot);
    check('asked again: the card is installed (one click) · an unknown name answers one line', {
      installed: blocksAgain.find((b) => b.kind === 'app_card')?.kind === 'app_card' ? (blocksAgain.find((b) => b.kind === 'app_card') as Extract<ChatBlock, { kind: 'app_card' }>).app.needsConsent === false : null,
      unknown,
    }, { installed: true, unknown: { output: 'No app called «Spreadsheet Wizard» was found in your apps, apps shared with you, or the marketplace.' } });

    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];
