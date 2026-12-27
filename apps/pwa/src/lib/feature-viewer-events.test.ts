import { expect, test } from 'bun:test';
import type { DaemonClient } from './daemon-client';
import { subscribeFeatureViewerChanges } from './feature-viewer-events';

test('authenticated local SSE triggers refresh only for a member session change', async () => {
  const encoder = new TextEncoder();
  let received!: () => void;
  const signalled = new Promise<void>(resolve => { received = resolve; });
  let changes = 0, path = '';
  const client = { fetchResponse: async (value: string) => {
    path = value;
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode('event: config.changed\ndata: {"detail":{"section":"other"}}\n\nevent: config.changed\ndata: {"detail":{"section":"feature-viewer"}}\n\n'));
      controller.close();
    } }));
  } } as unknown as DaemonClient;
  const stop = subscribeFeatureViewerChanges(client, () => { changes++; received(); });
  try { await signalled; expect(path).toBe('/v1/events?topics=config.changed'); expect(changes).toBe(1); }
  finally { stop(); }
});
