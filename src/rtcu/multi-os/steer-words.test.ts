import { describe, expect, test } from 'bun:test';
import { recognizeSteeringWords } from './steer-words.js';

describe('bounded steering words', () => {
  test('recognizes explicit Korean and English stops', () => {
    for (const [text, target] of [
      ['stop', 'both'], ['멈춰', 'both'], ['stop both', 'both'], ['둘 다 멈춰', 'both'],
      ['Stop the Windows side, go on with the Mac', 'windows'], ['stop mac', 'mac'],
      ['윈도우 쪽은 멈춰, 맥은 계속해', 'windows'], ['맥은 멈춰', 'mac'],
    ] as const) expect(recognizeSteeringWords(text)).toEqual({ kind: 'stop', target });
  });
  test('does not guess ambiguous or unrelated input', () => {
    expect(recognizeSteeringWords('stop windows and mac')).toEqual({ kind: 'clarify' });
    expect(recognizeSteeringWords('윈도우 멈춰 맥 멈춰')).toEqual({ kind: 'clarify' });
    expect(recognizeSteeringWords('stop windows, continue with windows')).toEqual({ kind: 'clarify' });
    expect(recognizeSteeringWords('tell me about Windows')).toEqual({ kind: 'unrelated' });
    expect(recognizeSteeringWords('')).toEqual({ kind: 'unrelated' });
    expect(recognizeSteeringWords('nonstop music')).toEqual({ kind: 'unrelated' });
  });
});
