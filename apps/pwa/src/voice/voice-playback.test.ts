import { expect, test } from 'bun:test';
import { createVoicePlayback } from './voice-playback';

test('speech activity follows live audio nodes, completion and cancellation', async () => {
  const original = globalThis.AudioContext;
  const sources: { onended?: () => void; stopped: boolean }[] = [];
  class AudioContextFixture {
    currentTime = 0;
    destination = {};
    createBuffer() { return { duration: 1, copyToChannel() {} }; }
    createBufferSource() {
      const source = {
        onended: undefined as (() => void) | undefined, stopped: false,
        connect() {}, disconnect() {}, start() {},
        stop() { this.stopped = true; },
      };
      sources.push(source);
      return source;
    }
    async close() {}
  }
  globalThis.AudioContext = AudioContextFixture as unknown as typeof AudioContext;
  const playback = createVoicePlayback();
  try {
    expect(playback.isPlaying()).toBe(false);
    // One PCM16 sample is sufficient to schedule a source in this synthetic device.
    playback.enqueue(new Uint8Array([0, 0]));
    expect(playback.isPlaying()).toBe(true);
    sources.at(-1)!.onended!();
    expect(playback.isPlaying()).toBe(false);
    playback.enqueue(new Uint8Array([0, 0]));
    playback.cancel();
    expect(sources.at(-1)!.stopped).toBe(true);
    expect(playback.isPlaying()).toBe(false);
  } finally {
    await playback.close();
    if (original) globalThis.AudioContext = original;
    else Reflect.deleteProperty(globalThis, 'AudioContext');
  }
});
