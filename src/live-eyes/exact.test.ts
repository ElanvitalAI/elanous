import { describe, expect, test } from 'bun:test';
import {
  UNREADABLE_SHARP_CARD,
  UNREADABLE_SHARP_VOICE,
  needsSharpReading,
  readExactFromPicture,
} from './exact.js';

const SAMPLE_BYTES = new Uint8Array([137, 80, 78, 71]);
const QUESTION_AT_MS = Date.UTC(2026, 11, 29, 10, 0, 0);
const CAPTURED_AT_MS = Date.UTC(2026, 11, 29, 10, 0, 1);
const BASE_AT_MS = 1000; // not-policy: test fixture timestamp
const LATER_AT_MS = 1100; // not-policy: test fixture timestamp

describe('needsSharpReading', () => {
  test('detects small print, exact words, and amount questions', () => {
    expect(needsSharpReading('What does that 12-pixel line say?')).toBe(true);
    expect(needsSharpReading('Read the small print at the bottom')).toBe(true);
    expect(needsSharpReading('What is the exact amount?')).toBe(true);
    expect(needsSharpReading('작은 글씨 뭐라고 써 있어?')).toBe(true);
  });

  test('routes ordinary amount questions to the sharp reader', () => {
    expect(needsSharpReading('How much is it?')).toBe(true);
    expect(needsSharpReading('가격은 얼마인가요?')).toBe(true);
    expect(needsSharpReading('금액이 얼마예요?')).toBe(true);
  });

  test('returns false for plain visual questions and empty input', () => {
    expect(needsSharpReading('what colour is this button')).toBe(false);
    expect(needsSharpReading('Is the sidebar open?')).toBe(false);
    expect(needsSharpReading('')).toBe(false);
    expect(needsSharpReading('   ')).toBe(false);
  });
});

describe('readExactFromPicture', () => {
  test('returns exact words for voice and card when readable', async () => {
    const out = await readExactFromPicture({
      question: 'What does that 12-pixel line say?',
      questionWindowId: 'shop-tab-1',
      questionAtMs: QUESTION_AT_MS,
      picture: {
        mime: 'image/png',
        bytes: SAMPLE_BYTES,
        capturedAtMs: CAPTURED_AT_MS,
        windowId: 'shop-tab-1',
        windowLabel: 'Shop Checkout',
      },
      readWithAgent: async () => ({
        readable: true,
        words: 'Returns accepted within 14 days with receipt',
      }),
    });

    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.words).toBe('Returns accepted within 14 days with receipt');
      expect(out.voiceText).toBe('Returns accepted within 14 days with receipt');
      expect(out.cardText).toBe('Returns accepted within 14 days with receipt');
      expect(out.windowChanged).toBe(false);
    }
  });

  test('includes moment/window when window changed between question and picture', async () => {
    const capturedAtMs = Date.UTC(2026, 11, 29, 10, 15, 30);
    const out = await readExactFromPicture({
      question: 'What does the small print say?',
      questionWindowId: 'shop-tab-1',
      questionAtMs: capturedAtMs - BASE_AT_MS,
      picture: {
        mime: 'image/png',
        bytes: SAMPLE_BYTES,
        capturedAtMs,
        windowId: 'shop-tab-2',
        windowLabel: 'Order Summary',
      },
      readWithAgent: async () => ({
        readable: true,
        words: 'Total includes 10% VAT',
      }),
    });

    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.windowChanged).toBe(true);
      expect(out.voiceText).toBe('From Order Summary at 10:15:30 UTC: Total includes 10% VAT');
      expect(out.cardText).toBe('From Order Summary at 10:15:30 UTC: Total includes 10% VAT');
    }
  });

  test('never returns guessed words when unreadable, empty, or throwing', async () => {
    for (const reader of [
      async () => ({ readable: false, words: 'should-be-ignored' }),
      async () => ({ readable: true, words: '   ' }),
      async () => {
        throw new Error('agent failed');
      },
    ]) {
      const out = await readExactFromPicture({
        question: 'What does the small line say?',
        questionWindowId: 'w1',
        questionAtMs: BASE_AT_MS,
        picture: {
          mime: 'image/png',
          bytes: SAMPLE_BYTES,
          capturedAtMs: LATER_AT_MS,
          windowId: 'w1',
        },
        readWithAgent: reader,
      });

      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.words).toBeNull();
        expect(out.voiceText).toBe(UNREADABLE_SHARP_VOICE);
        expect(out.cardText).toBe(UNREADABLE_SHARP_CARD);
      }
    }
  });

  test('malformed reader responses never publish guessed text', async () => {
    for (const value of [null, {}, { readable: 'unknown', words: '$19.99' }, { readable: 1, words: '$19.99' }]) {
      const out = await readExactFromPicture({
        question: 'What is the amount on this bill?',
        questionWindowId: 'bill', questionAtMs: BASE_AT_MS,
        picture: { mime: 'image/png', bytes: SAMPLE_BYTES, capturedAtMs: LATER_AT_MS, windowId: 'bill' },
        readWithAgent: async () => value as unknown as { readable: boolean; words?: string },
      });
      expect(out.ok).toBe(false);
      expect(out.words).toBeNull();
      expect(out.voiceText).toBe(UNREADABLE_SHARP_VOICE);
    }
  });

  test('does not publish a reader result after interruption', async () => {
    const ac = new AbortController();
    const out = await readExactFromPicture({
      question: 'What does the small line say?',
      questionWindowId: 'w1',
      questionAtMs: BASE_AT_MS,
      picture: { mime: 'image/png', bytes: SAMPLE_BYTES, capturedAtMs: LATER_AT_MS, windowId: 'w1' },
      signal: ac.signal,
      readWithAgent: async () => {
        ac.abort();
        return { readable: true, words: 'stale text' };
      },
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.reason).toBe('aborted');
      expect(out.words).toBeNull();
      expect(out.voiceText).toBe(UNREADABLE_SHARP_VOICE);
    }
  });

  test('treats empty picture bytes or aborted signal as failure', async () => {
    const emptyPic = await readExactFromPicture({
      question: 'What is the exact amount?',
      questionWindowId: 'w1',
      questionAtMs: BASE_AT_MS,
      picture: {
        mime: 'image/png',
        bytes: new Uint8Array(),
        capturedAtMs: LATER_AT_MS,
        windowId: 'w1',
      },
      readWithAgent: async () => ({ readable: true, words: '$19.99' }),
    });
    expect(emptyPic.ok).toBe(false);

    const ac = new AbortController();
    ac.abort();
    const aborted = await readExactFromPicture({
      question: 'What is the exact amount?',
      questionWindowId: 'w1',
      questionAtMs: BASE_AT_MS,
      picture: {
        mime: 'image/png',
        bytes: SAMPLE_BYTES,
        capturedAtMs: LATER_AT_MS,
        windowId: 'w1',
      },
      signal: ac.signal,
      readWithAgent: async () => ({ readable: true, words: '$19.99' }),
    });
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) expect(aborted.reason).toBe('aborted');
  });
});
