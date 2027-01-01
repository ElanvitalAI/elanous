import { expect, test } from 'bun:test';
import { hueEvents, motionResources, readHueEvents, type HueButtonEvent } from './hue-events.js';

test('only valid motion updates are passed on', () => {
  const payload = JSON.stringify([{ type: 'update', data: [
    { id: 'entrance', type: 'motion', motion: { motion: true, motion_valid: true } },
    { id: 'invalid', type: 'motion', motion: { motion: true, motion_valid: false } },
    { id: 'off', type: 'motion', motion: { motion: false } },
    { id: 'light', type: 'light', motion: { motion: true } },
  ] }]);
  expect(motionResources(payload)).toEqual(['entrance']);
  expect(motionResources('{')).toEqual([]);
});

test('SSE framing survives chunk boundaries and ignores an incomplete event', async () => {
  const encoder = new TextEncoder(), received: string[] = [];
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const part of ['data: [{"type":"upd', 'ate","data":[{"id":"entry","type":"motion",', '"motion":{"motion":true}}]}]\r\n\r\ndata: incomplete']) controller.enqueue(encoder.encode(part));
    controller.close();
  } });
  await readHueEvents(body, (id) => received.push(id));
  expect(received).toEqual(['entry']);
});

test('button events are extracted from both button_report and last_event', async () => {
  const payload = JSON.stringify([{ type: 'update', data: [
    { id: 'btn-1', type: 'button', button: { button_report: { event: 'short_release' } } },
    { id: 'btn-2', type: 'button', button: { last_event: 'long_press' } },
    { id: 'btn-3', type: 'button', button: {} },
  ] }]);
  expect(hueEvents(payload).buttons).toEqual([
    { id: 'btn-1', event: 'short_release' },
    { id: 'btn-2', event: 'long_press' },
  ]);
  const encoder = new TextEncoder(), buttons: HueButtonEvent[] = [];
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
    controller.close();
  } });
  await readHueEvents(body, { button: (btn) => buttons.push(btn) });
  expect(buttons).toEqual([
    { id: 'btn-1', event: 'short_release' },
    { id: 'btn-2', event: 'long_press' },
  ]);
});
