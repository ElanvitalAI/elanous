import { expect, test } from 'bun:test';
import { startFrames, type Seen } from './frames';

test('a picture requested before a pause cannot become the current picture after resume', async () => {
  const originalDocument = globalThis.document;
  const originalBitmap = globalThis.createImageBitmap;
  let answer!: (seen: Seen) => void;
  const pending = new Promise<Seen>((resolve) => { answer = resolve; });
  const changed: (Seen | 'paused')[] = [];
  const track = { stop() {}, requestFrame() {} };
  const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {} }), captureStream: () => ({ getVideoTracks: () => [track] }) };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => ({ width: 8, height: 8, close() {} }) });
  let calls = 0;
  const frames = startFrames(() => ++calls === 1 ? pending : new Promise<Seen>(() => {}), 60_000, (seen) => changed.push(seen)); // not-policy: prevents another sampling round in this test
  try {
    frames.pause(true);
    frames.pause(false);
    answer({ file: new File(['old'], 'old.png', { type: 'image/png' }) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(frames.last()).toBeNull();
    expect(changed).toEqual(['paused']);
  } finally {
    frames.stop();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument });
    Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: originalBitmap });
  }
});
