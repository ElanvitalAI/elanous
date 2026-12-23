import { expect, test } from 'bun:test';
import { paletteContrastWarnings, paletteToRoles } from './palette-roles.js';

test('maps five validated colors to existing board tokens', () => {
  expect(paletteToRoles(['#fff', '#eeeeee', '#123456', '#ccc', '#00aaff'])).toEqual({ '--bg': '#FFFFFF', '--surface': '#EEEEEE', '--fg': '#123456', '--border': '#CCCCCC', '--accent': '#00AAFF' });
  expect(() => paletteToRoles(['#fff'])).toThrow('exactly five');
  expect(() => paletteToRoles(['#fff', '#fff', '#fff', '#fff', '#xxxxxx'])).toThrow('Invalid HEX');
});

test('reports actual text contrast against background and surface', () => {
  expect(paletteContrastWarnings(paletteToRoles(['#fff', '#eee', '#000', '#ccc', '#f00']))).toEqual([]);
  expect(paletteContrastWarnings(paletteToRoles(['#fff', '#fff', '#fff', '#ccc', '#f00']))).toEqual([
    'Text on background has 1.00:1 contrast (minimum 4.5:1).',
    'Text on surface has 1.00:1 contrast (minimum 4.5:1).',
  ]);
});
