import { expect, test } from 'bun:test';
import { startFrames, type Seen } from './frames';

test('a decode started before a pause cannot publish a picture after resume', async () => {
  const originalDocument = globalThis.document;
  const originalBitmap = globalThis.createImageBitmap;
  let decode!: (picture: ImageBitmap) => void;
  let decoding!: () => void;
  const entered = new Promise<void>((resolve) => { decoding = resolve; });
  const changed: (Seen | 'paused')[] = [];
  let draws = 0, closed = 0, calls = 0;
  const track = { stop() {}, requestFrame() {} };
  const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() { draws++; } }), captureStream: () => ({ getVideoTracks: () => [track] }) };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: () => { decoding(); return new Promise<ImageBitmap>((resolve) => { decode = resolve; }); } });
  const frames = startFrames(() => ++calls === 1 ? Promise.resolve({ file: new File(['old'], 'old.png') }) : new Promise<Seen>(() => {}), 60_000, (seen) => changed.push(seen)); // not-policy: keeps further sampling outside this test
  try {
    await entered;
    frames.pause(true);
    frames.pause(false);
    decode({ width: 8, height: 8, close() { closed++; } } as ImageBitmap);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(frames.last()).toBeNull();
    expect(changed).toEqual(['paused']);
    expect(draws).toBe(0);
    expect(closed).toBe(1);
  } finally {
    frames.stop();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument });
    Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: originalBitmap });
  }
});
