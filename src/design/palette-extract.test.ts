import { describe, expect, test } from 'bun:test';
import { paletteFromCounts, paletteFromPage, paletteFromPixels } from './palette-extract';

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
  test('page extraction excludes unpainted text and border colours while keeping painted ones', async () => {
    const elements = [
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 0, 0)', color: 'rgb(0, 255, 0)', borderTopColor: 'rgb(0, 0, 255)', borderTopWidth: '0px', borderTopStyle: 'none' },
        childNodes: [{ nodeType: 3, textContent: '   \n\t  ' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(0, 255, 0)', borderTopColor: 'rgb(0, 0, 255)', borderTopWidth: '2px', borderTopStyle: 'solid' },
        childNodes: [{ nodeType: 3, textContent: 'Hello' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(255, 255, 0)', borderTopColor: 'rgb(255, 0, 255)', borderTopWidth: '2px', borderTopStyle: 'hidden' },
        childNodes: [],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
    ];
    const palette = await paletteFromPage(async expression => {
      const execute = new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${expression}`);
      return execute({ querySelectorAll: () => elements }, (el: typeof elements[number]) => el.style, 100, 100);
    });
    expect(palette).toEqual([
      { hex: '#0000FF', share: 1 / 3 },
      { hex: '#00FF00', share: 1 / 3 },
      { hex: '#FF0000', share: 1 / 3 },
    ]);
  });
});
