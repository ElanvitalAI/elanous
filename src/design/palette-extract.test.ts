import { describe, expect, test } from 'bun:test';
import { paletteFromCounts, paletteFromPixels } from './palette-extract';

describe('palette extraction', () => {
  test('merges four-bit buckets and sorts by area then hex', () => {
    expect(paletteFromCounts([{hex:'#123456',area:2},{hex:'#1f3f5f',area:1},{hex:'#FF0000',area:3},{hex:'#00FF00',area:1}])).toEqual([
      {hex:'#113355',share:3/7},{hex:'#FF0000',share:3/7},{hex:'#00FF00',share:1/7},
    ]);
  });
  test('pixels use alpha and ignore transparent pixels', () => {
    expect(paletteFromPixels(new Uint8Array([255,0,0,255, 0,255,0,255, 0,0,255,0]))).toEqual([
      {hex:'#00FF00',share:0.5},{hex:'#FF0000',share:0.5},
    ]);
  });
  test('does not invent colours for insufficient input', () => {
    expect(paletteFromCounts([{hex:'#abcdef',area:4}])).toEqual([{hex:'#AACCEE',share:1}]);
    expect(paletteFromPixels(new Uint8Array())).toEqual([]);
  });
});
