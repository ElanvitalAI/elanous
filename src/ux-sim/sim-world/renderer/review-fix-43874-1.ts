import assert from 'node:assert/strict';
import type { GrantBridge } from '../../../../apps/desktop/src/credit-redeem/renderer.js';
import type { SimWorldScenario } from '../types.js';

type Link = Parameters<Parameters<GrantBridge['onGrantLink']>[0]>[0];
type PreviewResult = Awaited<ReturnType<GrantBridge['preview']>>;
type CompletionOrder = 'older-first' | 'latest-first';

const fixture = new URL('../../worlds/packs/renderer/review-fix-43874-1.yaml', import.meta.url);

async function driveRenderer(order: CompletionOrder): Promise<void> {
  const { preview: { older, latest } } = Bun.YAML.parse(await Bun.file(fixture).text()) as {
    preview: { older: Link; latest: Link };
  };
  const listeners = new Map<string, () => void>();
  const requests: Array<{ link: Link; resolve: (result: PreviewResult) => void; reject: (error: Error) => void }> = [];
  const accepts: Link[] = [];
  let onLink: ((link: Link) => void) | undefined;
  let html = '';
  const card = {
    set innerHTML(value: string) { html = value; listeners.clear(); },
    querySelector(selector: string) {
      return {
        addEventListener(event: string, fn: () => void) { listeners.set(`${selector}:${event}`, fn); },
        focus() {},
      };
    },
    querySelectorAll: () => [],
  };
  const bridge: GrantBridge = {
    onGrantLink(callback) { onLink = callback; },
    preview(code, relay) {
      return new Promise((resolve, reject) => requests.push({ link: { code, relay }, resolve, reject }));
    },
    async accept(code, relay) {
      accepts.push({ code, relay });
      return { ok: false, message: 'Accept fixture' };
    },
  };
  Object.defineProperty(globalThis, 'document', { value: { getElementById: () => card } });
  Object.defineProperty(globalThis, 'window', { value: { elanousGrant: bridge } });
  await import('../../../../apps/desktop/src/credit-redeem/renderer.js');

  assert.ok(onLink, 'the production renderer registered its link listener');
  onLink({ ...latest, code: ' ' });
  assert.equal(requests.length, 0, 'blank input does not call the preview bridge');
  assert.ok(html.includes('msg'), 'blank input displays validation');

  onLink(latest);
  const single = requests.pop();
  assert.deepEqual(single?.link, latest);
  single!.resolve({ ok: false, message: 'Preview unavailable' });
  await Promise.resolve();
  assert.ok(html.includes('Preview unavailable') && html.includes(latest.code));
  assert.ok(latest.relay && html.includes(latest.relay), 'a failed preview retains the relay for retry');

  onLink(older);
  onLink(latest);
  const [stale, current] = requests.splice(0);
  assert.ok(stale && current);
  const currentPending = html;
  stale.reject(new Error('Stale IPC rejection'));
  await Promise.resolve();
  assert.equal(html, currentPending, 'a stale rejection leaves the current preview pending');
  current.reject(new Error('Current IPC rejection'));
  await Promise.resolve();
  assert.ok(html.includes('Could not preview the code. Try again.'));
  assert.ok(html.includes(latest.code) && html.includes(latest.relay));
  assert.match(html, /id="go"\s*>/, 'Continue is enabled after the IPC rejection');
  const retry = listeners.get('#go:click');
  assert.ok(retry);
  retry();
  const retried = requests.pop();
  assert.ok(retried);
  assert.deepEqual(retried.link, latest, 'Continue retries the same code and relay');
  retried.resolve({ ok: false, message: 'Retry fixture' });
  await Promise.resolve();
  assert.ok(html.includes('Retry fixture'));

  onLink(older);
  onLink(latest);
  assert.deepEqual(requests.map(({ link }) => link), [older, latest]);
  const [olderRequest, latestRequest] = requests;
  const pending = html;
  assert.ok(pending.includes(latest.code));
  assert.ok(latest.relay && pending.includes(latest.relay));
  const finish = async (request: typeof requests[number], from: string) => {
    request.resolve({ ok: true, offer: { from, jobs: ['credits'], perSeat: 'credit', left: 'available', until: 'expiry' } });
    await Promise.resolve();
  };

  if (order === 'older-first') {
    await finish(olderRequest!, 'Older offer');
    assert.equal(html, pending, 'stale response must leave the latest preview pending');
  }
  await finish(latestRequest!, 'Latest offer');
  assert.ok(html.includes(latest.code) && html.includes('Latest offer'), 'latest offer uses its own input');
  if (order === 'latest-first') {
    const latestOffer = html;
    await finish(olderRequest!, 'Older offer');
    assert.equal(html, latestOffer, 'stale response must leave the latest offer visible');
  }
  const accept = listeners.get('#accept:click');
  assert.ok(accept);
  accept();
  assert.deepEqual(accepts, [latest], 'accept uses the displayed offer’s input and relay');
}

// The renderer owns its window state at module scope. Give each ordering a fresh process.
export async function checkPreviewOrder(order: CompletionOrder, cwd?: string): Promise<void> {
  const child = Bun.spawn([process.execPath, import.meta.path, order], { cwd, stderr: 'pipe' });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  assert.equal(code, 0, stderr.trim());
}

if (import.meta.main) {
  const order = process.argv.at(-1);
  assert.ok(order === 'older-first' || order === 'latest-first');
  await driveRenderer(order);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-FIX-43874-1',
  title: 'Overlapping deep-link previews preserve the latest request and allow retry after IPC rejection',
  async run(ctx) {
    for (const order of ['older-first', 'latest-first'] as const) {
      try {
        await checkPreviewOrder(order, ctx.universeRoot);
      } catch (error) {
        return { ok: false, diff: `${order}: ${String(error)}` };
      }
      ctx.recorder.step(order);
      ctx.recorder.event('renderer.preview-completion', { order, latestAcceptArgumentsVerified: true });
    }
    return { ok: true };
  },
}];
