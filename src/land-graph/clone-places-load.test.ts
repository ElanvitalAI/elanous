import { expect, mock, test } from 'bun:test';

// A Windows computer has no libc.so.6. The program's start loads this file on every computer, so loading it opens nothing.
test('loading the book of clone places opens no system library', async () => {
  const opened: string[] = [], real = { ...await import('bun:ffi') };
  mock.module('bun:ffi', () => ({ ...real, dlopen: (name: string) => { opened.push(name); throw new Error(`Failed to open library "${name}"`); } }));
  try {
    const { inspectPlaces } = await import('./clone-places.js');
    expect(typeof inspectPlaces).toBe('function');
    expect(opened).toEqual([]);
  } finally { mock.module('bun:ffi', () => real); }
});
