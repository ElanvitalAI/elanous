// FIGURES fixed keys stay readable by the screen parsers; the spinner cycles bare glyphs
// and survives a double stop().
import { describe, expect, test } from 'bun:test';
import { FIGURES, createSpinner } from './render.js';

describe('FIGURES', () => {
  test('tool-call head matches the frame-state tool-activity regex', () => {
    expect(`${FIGURES.BLACK_CIRCLE} Read(src/a.ts)`).toMatch(/^\s*[⏺●]\s+\w+\(/);
  });

  test('result bracket and ellipsis keep their code points', () => {
    expect(FIGURES.RESULT_BRACKET).toBe('⎿');
    expect(FIGURES.ELLIPSIS).toBe('…');
  });

  test('every glyph is a single code point', () => {
    for (const glyph of Object.values(FIGURES)) expect([...glyph]).toHaveLength(1);
  });
});

describe('createSpinner', () => {
  test('char() is an uncoloured single glyph distinct from the tool-call head', () => {
    const s = createSpinner();
    const ch = s.char();
    expect([...ch]).toHaveLength(1);
    expect(ch).not.toContain('\u001b');
    expect(ch).not.toBe(FIGURES.BLACK_CIRCLE);
  });

  test('frames cycle, come back to the first glyph, and stop() twice is safe', async () => {
    const s = createSpinner(5);
    const first = s.char();
    s.start();
    expect(s.isRunning()).toBe(true);
    const seen = new Set<string>();
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && (s.frame() < 2 || s.char() !== first)) {
      seen.add(s.char());
      await new Promise(r => setTimeout(r, 2));
    }
    s.stop();
    s.stop();
    expect(s.isRunning()).toBe(false);
    expect(seen.size).toBeGreaterThan(1);
    expect(s.char()).toBe(first);
    expect(s.elapsed()).toBeGreaterThanOrEqual(0);
  });
});
