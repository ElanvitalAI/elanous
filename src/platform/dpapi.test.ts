import { expect, test } from 'bun:test';
import { ptr, toArrayBuffer } from 'bun:ffi';
import { createDpapi } from './dpapi.js';

type LoadBindings = NonNullable<Parameters<typeof createDpapi>[1]>;
type CryptData = NonNullable<ReturnType<LoadBindings>>['CryptProtectData'];

test('DPAPI uses the 64-bit DATA_BLOB ABI and current-user noninteractive flags', () => {
  const protectedBytes = Uint8Array.of(0xfb, 0xff, 0x04);
  const plainBytes = Uint8Array.of(0x00, 0xa4);
  const freed: boolean[] = [];
  let allocation = new Uint8Array();
  function fakeCrypt(expected: Uint8Array, result: Uint8Array) {
    const invoke: CryptData = (input, description, entropy, reserved, prompt, flags, output) => {
      expect([description, entropy, reserved, prompt, flags]).toEqual([null, null, null, null, 1]);
      const inBlob = new DataView(input.buffer, input.byteOffset, input.byteLength);
      const size = inBlob.getUint32(0, true);
      const address = Number(inBlob.getBigUint64(8, true)) as Parameters<typeof toArrayBuffer>[0];
      expect(size).toBe(expected.length);
      expect(Buffer.from(toArrayBuffer(address, 0, size)).equals(expected)).toBe(true);
      const outBlob = new DataView(output.buffer, output.byteOffset, output.byteLength);
      allocation = result.slice();
      outBlob.setUint32(0, allocation.length, true);
      outBlob.setBigUint64(8, BigInt(ptr(allocation)), true);
      return 1;
    };
    return invoke;
  }
  const adapter = createDpapi('win32', () => ({
    CryptProtectData: fakeCrypt(plainBytes, protectedBytes),
    CryptUnprotectData: fakeCrypt(protectedBytes, plainBytes),
    LocalFree(address) {
      freed.push(address === ptr(allocation));
      allocation.fill(0);
      return null;
    },
    GetLastError: () => 0,
  }));
  expect(adapter.available()).toBe(true);
  const protectedResult = adapter.protect(plainBytes);
  expect(Buffer.from(protectedResult).equals(protectedBytes)).toBe(true);
  expect(Buffer.from(adapter.unprotect(protectedResult)).equals(plainBytes)).toBe(true);
  expect(freed).toEqual([true, true]);
});

test('DLL load failure is cached, and native operation failure remains an error', () => {
  let loads = 0;
  const load = () => {
    loads++;
    throw new Error('DLL load failed');
  };
  expect(createDpapi('linux', load).available()).toBe(false);
  expect(loads).toBe(0);
  const unavailable = createDpapi('win32', load);
  expect(unavailable.available()).toBe(false);
  expect(unavailable.available()).toBe(false);
  expect(loads).toBe(1);
  const failed = createDpapi('win32', () => ({
    CryptProtectData: () => 0,
    CryptUnprotectData: () => 0,
    LocalFree: () => { throw new Error('no allocation to free'); },
    GetLastError: () => 13,
  }));
  expect(failed.available()).toBe(true);
  expect(() => failed.protect(Uint8Array.of(0))).toThrow('CryptProtectData failed (Windows error 13)');
  expect(() => failed.unprotect(Uint8Array.of(0))).toThrow('CryptUnprotectData failed (Windows error 13)');
});
