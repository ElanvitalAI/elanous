import { expect, test } from 'bun:test';
import { readBoundedRelayResponse } from './host-connector.js';

test('preserves response bytes up to the frame limit', async () => {
  const body = new Uint8Array([0, 255, 1, 2]);
  expect(await readBoundedRelayResponse(new Response(body), body.length)).toEqual(body);
  expect(await readBoundedRelayResponse(new Response(null), 0)).toEqual(new Uint8Array());
});

test('stops reading and cancels an oversized response', async () => {
  let read = 0;
  let cancelled = false;
  const response = new Response(new ReadableStream<Uint8Array>({
    pull(controller) { read += 1; controller.enqueue(new Uint8Array(4)); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }));
  expect(await readBoundedRelayResponse(response, 8)).toBeUndefined();
  expect(read).toBe(3);
  expect(cancelled).toBe(true);
});
