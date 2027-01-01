import { expect, test } from 'bun:test';
import { startFrames, type Seen } from './frames';

test('preview uses the painted frame without asking the source again', async () => {
  const beforeDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const beforeBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  const events: string[] = []; let calls = 0;
  const track = { requestFrame: () => { events.push('sent'); }, stop() {} };
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() { events.push('painted'); } }), toDataURL: () => { events.push('preview'); return 'data:image/png;base64,YmxhY2s='; }, captureStream: () => ({ getVideoTracks: () => [track] }) };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => ({ width: 2, height: 2, close() {} }) });
  let preview: string | undefined;
  const frames = startFrames(async () => { calls++; return { file: new File(['black'], 'screen.png') }; }, 10000, (_seen, src) => { preview = src; }); // not-policy: test interval
  try {
    await new Promise((done) => setTimeout(done, 0)); // wait-reason: bitmap decoding is asynchronous
    expect(calls).toBe(1);
    expect(events).toEqual(['painted', 'preview', 'sent']);
    expect(preview).toBe('data:image/png;base64,YmxhY2s=');
  } finally {
    frames.stop();
    if (beforeDocument) Object.defineProperty(globalThis, 'document', beforeDocument); else delete (globalThis as { document?: unknown }).document;
    if (beforeBitmap) Object.defineProperty(globalThis, 'createImageBitmap', beforeBitmap); else delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
  }
});

test('pausing discards an in-flight picture and sends no frame', async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let sent = 0, resolve!: (value: Seen) => void;
  const track = { requestFrame: () => { sent++; }, stop() {} };
  const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {} }), captureStream: () => ({ getVideoTracks: () => [track] }) };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  const frames = startFrames(() => new Promise<Seen>((done) => { resolve = done; }), 10000, () => {}); // not-policy: test interval
  try {
    frames.pause(true);
    expect(sent).toBe(0);
    resolve({ why: 'failed' });
    await Promise.resolve(); await Promise.resolve();
    expect(sent).toBe(0);
  } finally {
    frames.stop();
    if (before) Object.defineProperty(globalThis, 'document', before); else delete (globalThis as { document?: unknown }).document;
  }
});
