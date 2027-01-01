import { describe, expect, test } from 'bun:test';
import {
  AWAITING_SHARP_VOICE,
  UNREADABLE_SHARP_CARD,
  UNREADABLE_SHARP_VOICE,
} from '../../../../../src/live-eyes/exact';
import { createBrowserSharpCapturer, SharpReadingCoordinator } from './sharp';
import { LOOK_PICTURE_EVENT } from '../look-at-this';

const SAMPLE_BYTES = new Uint8Array([137, 80, 78, 71]);
const ZERO = 0; // not-policy: test counter initial value
const CAPTURED_AT_MS = Date.UTC(2026, 11, 29, 10, 0, 1);
const RETRY_CAPTURED_MS = 2000; // not-policy: test fixture timestamp

test('browser sharp capture preserves the actual captured window identity', async () => {
  const original = globalThis.window;
  const fake = new EventTarget() as Window;
  Object.assign(fake, { open: () => null });
  Object.assign(globalThis, { window: fake });
  try {
    const capture = createBrowserSharpCapturer({ getWindowId: () => ({ windowId: 'old-window' }) });
    const result = capture({ id: 'live-sharp-test' });
    fake.dispatchEvent(new CustomEvent(LOOK_PICTURE_EVENT, { detail: {
      id: 'live-sharp-test', file: { mime: 'image/png', base64: 'iVBORw==' }, over: [],
      view: { id: '123', title: 'Bill' },
    } }));
    const picture = await result;
    expect(picture.picture?.windowId).toBe('123');
    expect(picture.picture?.windowLabel).toBe('Bill');
  } finally {
    Object.assign(globalThis, { window: original });
  }
});

describe('SharpReadingCoordinator', () => {
  test('sharp captures use the live desktop capture door', async () => {
    const ids: string[] = [];
    const coord = new SharpReadingCoordinator({
      capturePicture: async ({ id }) => { ids.push(id); return { ok: false, reason: 'capture-failed' }; },
      readWithAgent: async () => ({ readable: false }),
    });
    await coord.ask({ question: 'What is the amount?', questionWindowId: 'bill' });
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/^live-/);
  });
  test('a rejected capture fails closed without using the stream answer', async () => {
    const voices: string[] = [];
    const coord = new SharpReadingCoordinator({
      capturePicture: async () => { throw new Error('capture failed'); },
      readWithAgent: async () => { throw new Error('unexpected agent call'); },
      callbacks: { onVoice: (text) => voices.push(text) },
    });
    const result = await coord.ask({ question: 'What does the small line say?', streamAnswer: 'invented', questionWindowId: 'shop' });
    expect(result.kind).toBe('unreadable');
    expect(result.exactWords).toBeNull();
    expect(voices).toEqual([AWAITING_SHARP_VOICE, UNREADABLE_SHARP_VOICE]);
  });

  test('plain question takes no extra picture and uses stream answer', async () => {
    let captures = ZERO;
    let agentCalls = ZERO;
    const voices: string[] = [];
    const cards: Array<string | null> = [];

    const coord = new SharpReadingCoordinator({
      callbacks: {
        onVoice: (v) => voices.push(v),
        onCard: (c) => cards.push(c),
      },
      capturePicture: async () => {
        captures++;
        return { ok: false, reason: 'capture-failed' };
      },
      readWithAgent: async () => {
        agentCalls++;
        return { readable: true, words: 'should not run' };
      },
    });

    const res = await coord.ask({
      question: 'what colour is this button',
      streamAnswer: 'The button is blue.',
      questionWindowId: 'shop-1',
    });

    expect(res.kind).toBe('plain-stream');
    expect(res.pictureTaken).toBe(false);
    expect(captures).toBe(0);
    expect(agentCalls).toBe(0);
    expect(voices).toEqual(['The button is blue.']);
    expect(cards).toEqual([]);
  });

  test('awaits with "let me look closely", ignores invented stream line, and syncs voice + card', async () => {
    let captures = ZERO;
    let agentCalls = ZERO;
    const voices: string[] = [];
    const cards: Array<string | null> = [];

    const coord = new SharpReadingCoordinator({
      now: () => 1_735_440_000_000,
      callbacks: {
        onVoice: (v) => voices.push(v),
        onCard: (c) => cards.push(c),
      },
      capturePicture: async () => {
        captures++;
        return {
          ok: true,
          picture: {
            mime: 'image/png',
            bytes: SAMPLE_BYTES,
            capturedAtMs: CAPTURED_AT_MS,
            windowId: 'shop-1',
            windowLabel: 'Shop Page',
          },
        };
      },
      readWithAgent: async () => {
        agentCalls++;
        return {
          readable: true,
          words: 'Returns accepted within 14 days with receipt',
        };
      },
    });

    const res = await coord.ask({
      question: 'What does that 12-pixel line say?',
      streamAnswer: 'Free shipping over $50',
      questionWindowId: 'shop-1',
    });

    expect(res.kind).toBe('sharp-read');
    expect(captures).toBe(1);
    expect(agentCalls).toBe(1);
    expect(voices).toEqual([
      AWAITING_SHARP_VOICE,
      'Returns accepted within 14 days with receipt',
    ]);
    expect(cards).toEqual([
      AWAITING_SHARP_VOICE,
      'Returns accepted within 14 days with receipt',
    ]);
  });

  test('coalesces concurrent identical requests and recovers after abort', async () => {
    let captures = ZERO;
    let releaseCapture!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseCapture = r;
    });

    const coord = new SharpReadingCoordinator({
      capturePicture: async ({ signal }) => {
        captures++;
        if (captures === 1) {
          await firstGate;
          if (signal?.aborted) return { ok: false, reason: 'aborted' };
        }
        return {
          ok: true,
          picture: {
            mime: 'image/png',
            bytes: SAMPLE_BYTES,
            capturedAtMs: RETRY_CAPTURED_MS,
            windowId: 'shop-1',
          },
        };
      },
      readWithAgent: async () => ({ readable: true, words: 'Exact $12.34' }),
    });

    const ac = new AbortController();
    const p1 = coord.ask({
      question: 'What is the exact amount?',
      questionWindowId: 'shop-1',
      signal: ac.signal,
    });
    const p2 = coord.ask({
      question: 'What is the exact amount?',
      questionWindowId: 'shop-1',
    });

    // Concurrent identical call shares the same capture.
    expect(captures).toBe(1);
    ac.abort();
    releaseCapture();

    const r1 = await p1;
    const r2 = await p2;
    expect(r1.kind).toBe('unreadable');
    expect(r2.kind).toBe('unreadable');

    // After interruption, a fresh request succeeds cleanly.
    const r3 = await coord.ask({
      question: 'What is the exact amount?',
      questionWindowId: 'shop-1',
    });
    expect(r3.kind).toBe('sharp-read');
    if (r3.kind === 'sharp-read') {
      expect(r3.exactWords).toBe('Exact $12.34');
    }
    expect(captures).toBe(2);
  });

  test('a retry starts a new capture before the interrupted capture settles', async () => {
    // source: #66335
    let captures = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const coord = new SharpReadingCoordinator({
      capturePicture: async () => {
        captures++;
        if (captures === 1) await gate;
        return { ok: true, picture: { mime: 'image/png', bytes: SAMPLE_BYTES, capturedAtMs: CAPTURED_AT_MS, windowId: 'bill' } };
      },
      readWithAgent: async () => ({ readable: true, words: '$12.34' }),
    });
    const controller = new AbortController();
    const first = coord.ask({ question: 'What is the amount?', questionWindowId: 'bill', signal: controller.signal });
    controller.abort();
    const retry = coord.ask({ question: 'What is the amount?', questionWindowId: 'bill' });
    expect(captures).toBe(2);
    release();
    expect((await first).kind).toBe('unreadable');
    expect((await retry).kind).toBe('sharp-read');
  });

  test('capture failure or unreadable picture says so and names no guessed words', async () => {
    const voices: string[] = [];
    const cards: Array<string | null> = [];
    const coord = new SharpReadingCoordinator({
      callbacks: {
        onVoice: (v) => voices.push(v),
        onCard: (c) => cards.push(c),
      },
      capturePicture: async () => ({ ok: false, reason: 'timeout' }),
      readWithAgent: async () => ({ readable: true, words: 'should never run' }),
    });

    const res = await coord.ask({
      question: 'What does the small print say?',
      streamAnswer: 'Invented guarantee',
      questionWindowId: 'shop-1',
    });

    expect(res.kind).toBe('unreadable');
    if (res.kind === 'unreadable') {
      expect(res.exactWords).toBeNull();
      expect(res.reason).toBe('timeout');
    }
    expect(voices).toEqual([AWAITING_SHARP_VOICE, UNREADABLE_SHARP_VOICE]);
    expect(cards).toEqual([AWAITING_SHARP_VOICE, UNREADABLE_SHARP_CARD]);
    expect(voices.join(' ')).not.toContain('Invented guarantee');
    expect(cards.join(' ')).not.toContain('Invented guarantee');
  });
});
