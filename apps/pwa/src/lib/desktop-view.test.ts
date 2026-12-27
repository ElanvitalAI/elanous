import { expect, test } from 'bun:test';
import { DESKTOP_VIEW_STORAGE_KEY, DESKTOP_VIEW_PARTS_KEY, loadDesktopView, saveDesktopView, loadDesktopViewParts, saveDesktopViewParts } from './desktop-view';

test('view defaults safely and a choice survives a new reader', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  expect(loadDesktopView(storage)).toBe('simple');
  values.set(DESKTOP_VIEW_STORAGE_KEY, 'invalid');
  expect(loadDesktopView(storage)).toBe('simple');
  saveDesktopView(storage, 'full');
  expect(loadDesktopView(storage)).toBe('full');
  saveDesktopView(storage, 'simple');
  expect(loadDesktopView(storage)).toBe('simple');
});

test('unavailable storage falls back without throwing', () => {
  const storage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  expect(loadDesktopView(storage)).toBe('simple');
  expect(() => saveDesktopView(storage, 'full')).not.toThrow();
  expect(loadDesktopViewParts(storage)).toEqual({ rail: false, studios: false, usage: false, bottom: false, account: false });
});

test('individual parts persist and malformed data falls back safely', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  data.set(DESKTOP_VIEW_PARTS_KEY, 'bad');
  expect(loadDesktopViewParts(storage).rail).toBe(false);
  const parts = { ...loadDesktopViewParts(storage), rail: true, usage: true };
  saveDesktopViewParts(storage, parts);
  expect(loadDesktopViewParts(storage)).toEqual(parts);
});
