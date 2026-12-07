// DESKTOP-CHAT-RICH-WIDGETS round 2 — value chips · key-region crop · source line (pure half). Literal expectations.
import { describe, expect, test } from 'bun:test';
import { cropStyle, foundValuesFromOutput, keyRegion, sourceWords } from './found-values';

const RESULT = {
  output: 'Read the booth price page',
  structured: {
    capture: { src: 'data:image/png;base64,AAAA', width: 1280, height: 2000 },
    source: { url: 'https://expo.example.com/booths?id=7', title: 'Booth prices · Expo 2027' },
    values: [
      { kind: 'price', label: 'Booth 3x3m', value: '₩2,400,000', box: { x: 600, y: 900, w: 180, h: 28 } },
      { kind: 'date', label: 'Opens', value: '2027-01-04', box: { x: 600, y: 940, w: 120, h: 24 } },
      { kind: 'number', value: 42 },
      { kind: 'table', label: 'Options', rows: [['Option', 'Price'], ['LED', '45,000'], ['Desk', '350,000']] },
      { kind: 'table', rows: [['only a header']] },
      { kind: 'guess', value: 'x' },
      { kind: 'text', value: '   ' },
    ],
  },
};

describe('found values', () => {
  test('structured values → chips; unknown kinds, empty values and header-only tables dropped', () => {
    const f = foundValuesFromOutput(RESULT)!;
    expect(f.chips).toEqual([
      { kind: 'price', value: '₩2,400,000', label: 'Booth 3x3m', box: { x: 600, y: 900, w: 180, h: 28 } },
      { kind: 'date', value: '2027-01-04', label: 'Opens', box: { x: 600, y: 940, w: 120, h: 24 } },
      { kind: 'number', value: '42' },
      { kind: 'table', value: '2 rows', rows: [['Option', 'Price'], ['LED', '45,000'], ['Desk', '350,000']], label: 'Options' },
    ]);
    expect(f.capture).toEqual({ src: 'data:image/png;base64,AAAA', width: 1280, height: 2000 });
    expect(f.source).toEqual({ url: 'https://expo.example.com/booths?id=7', title: 'Booth prices · Expo 2027' });
  });

  test('no structured values → null; unsafe capture and source addresses dropped', () => {
    expect(foundValuesFromOutput({ output: 'The price is ₩2,400,000' })).toBe(null);
    expect(foundValuesFromOutput('plain')).toBe(null);
    const f = foundValuesFromOutput({ values: [{ kind: 'price', value: '$5' }], capture: 'javascript:alert(1)', url: 'file:///etc/passwd' })!;
    expect(f).toEqual({ chips: [{ kind: 'price', value: '$5' }] });
    expect(foundValuesFromOutput({ content: [{ type: 'text', structuredContent: { values: [{ kind: 'date', value: '2027-01-04' }] } }] })?.chips)
      .toEqual([{ kind: 'date', value: '2027-01-04' }]);
  });

  test('key region: boxes joined, padded, at least 120 high, inside the capture', () => {
    const f = foundValuesFromOutput(RESULT)!;
    expect(keyRegion(f.chips, { width: 1280, height: 2000 })).toEqual({ x: 584, y: 872, w: 212, h: 120 });
    expect(keyRegion([{ kind: 'price', value: '$1', box: { x: 0, y: 0, w: 50, h: 10 } }], { width: 40, height: 100 }))
      .toEqual({ x: 0, y: 0, w: 40, h: 100 });
    expect(keyRegion([{ kind: 'price', value: '$1' }], { width: 100, height: 100 })).toBe(null);
    // A box past the bottom edge: the region stops at the capture's edge.
    expect(keyRegion([{ kind: 'price', value: '$1', box: { x: 10, y: 380, w: 50, h: 40 } }], { width: 300, height: 400 }))
      .toEqual({ x: 0, y: 280, w: 76, h: 120 });
  });

  test('crop CSS and the source line', () => {
    expect(cropStyle({ x: 584, y: 872, w: 212, h: 120 }, 1280)).toEqual({
      frame: { aspectRatio: '212 / 120' },
      image: { width: '603.77%', left: '-275.47%', top: '-726.67%' },
    });
    expect(sourceWords({ url: 'https://expo.example.com/booths', title: 'Booth prices' })).toEqual({ title: 'Booth prices', host: 'expo.example.com' });
    expect(sourceWords({ url: 'https://expo.example.com/booths' })).toEqual({ title: 'expo.example.com', host: 'expo.example.com' });
  });
});
