import { expect, test } from 'bun:test';
import type { CdpClient, CdpIncomingEvent } from '../../../browser-cdp/client.js';
import { PavilionScenePage } from './pavilion-scene-browser.js';

test('late project replies do not send commands after the page has closed', async () => {
  let listener: ((event: CdpIncomingEvent) => void) | undefined;
  let resolveRequest!: (value: unknown) => void;
  const replies: string[] = [];
  const client = {
    send: async () => ({}),
    on: (_method: string, callback: (event: CdpIncomingEvent) => void) => { listener = callback; return () => { listener = undefined; }; },
    navigate: async () => ({ frameId: 'scene' }),
    evaluate: async (expression: string) => { replies.push(expression); },
    close: async () => {},
  } as unknown as CdpClient;
  const page = new PavilionScenePage(client);
  await page.exposeBinding('projectRequest', () => new Promise(resolve => { resolveRequest = resolve; }));
  await page.goto('about:blank');
  listener!({ method: 'Runtime.bindingCalled', params: { name: '__pavilionBinding', payload: JSON.stringify({ id: 1, name: 'projectRequest', args: [] }) } });
  await Promise.resolve();
  await page.close();
  resolveRequest({ ok: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(replies).toEqual([]);
});

test('project replies are delivered while the page remains open', async () => {
  let listener: ((event: CdpIncomingEvent) => void) | undefined;
  const replies: string[] = [];
  const client = {
    send: async () => ({}),
    on: (_method: string, callback: (event: CdpIncomingEvent) => void) => { listener = callback; return () => {}; },
    navigate: async () => ({ frameId: 'scene' }),
    evaluate: async (expression: string) => { replies.push(expression); },
    close: async () => {},
  } as unknown as CdpClient;
  const page = new PavilionScenePage(client);
  await page.exposeBinding('projectRequest', () => ({ ok: true }));
  await page.goto('about:blank');
  listener!({ method: 'Runtime.bindingCalled', params: { name: '__pavilionBinding', payload: JSON.stringify({ id: 2, name: 'projectRequest', args: [] }) } });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(replies).toEqual(['globalThis.__pavilionResolve(2, true, {"ok":true})']);
  await page.close();
});
