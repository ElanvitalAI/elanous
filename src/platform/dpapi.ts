import { win32 } from 'node:path';
import type { Pointer } from 'bun:ffi';

export interface Dpapi {
  available(): boolean;
  protect(bytes: Uint8Array): Uint8Array;
  unprotect(bytes: Uint8Array): Uint8Array;
}

const CRYPTPROTECT_UI_FORBIDDEN = 0x01;
// Bun's Windows targets use a 64-bit DATA_BLOB: DWORD, padding, BYTE*.
const BLOB_POINTER_OFFSET = 8;
const BLOB_SIZE = 16;

type CryptData = (
  input: Uint8Array, description: null, entropy: null, reserved: null,
  prompt: null, flags: number, output: Uint8Array,
) => number;

interface DpapiBindings {
  CryptProtectData: CryptData;
  CryptUnprotectData: CryptData;
  // The freed handle is never read; Bun types the FFI return as `bigint | Pointer | null` (the PWA build typecheck refused `Pointer | null`).
  LocalFree: (data: Pointer) => unknown;
  GetLastError: () => number;
}

const cryptSignature = {
  args: ['buffer', 'ptr', 'ptr', 'ptr', 'ptr', 'u32', 'buffer'],
  returns: 'i32',
} as const;

function loadBindings(): DpapiBindings | null {
  const windows = process.env.SystemRoot;
  if (!windows || !win32.isAbsolute(windows)) return null;
  const system = win32.join(windows, 'System32');
  const { dlopen } = require('bun:ffi') as typeof import('bun:ffi');
  const kernel = dlopen(win32.join(system, 'kernel32.dll'), {
    LocalFree: { args: ['ptr'], returns: 'ptr' },
    GetLastError: { args: [], returns: 'u32' },
  });
  try {
    const crypt = dlopen(win32.join(system, 'crypt32.dll'), {
      CryptProtectData: cryptSignature,
      CryptUnprotectData: cryptSignature,
    });
    return { ...crypt.symbols, ...kernel.symbols };
  } catch {
    kernel.close();
    return null;
  }
}

export function createDpapi(
  platform: NodeJS.Platform = process.platform,
  load: () => DpapiBindings | null = loadBindings,
): Dpapi {
  let bindings: DpapiBindings | null | undefined;
  function native(): DpapiBindings | null {
    if (bindings === undefined) {
      try {
        bindings = platform === 'win32' ? load() : null;
      } catch {
        bindings = null;
      }
    }
    return bindings;
  }

  function transform(operation: 'CryptProtectData' | 'CryptUnprotectData', bytes: Uint8Array): Uint8Array {
    const api = native();
    if (!api) throw new Error('Windows DPAPI is unavailable');
    const { ptr, toArrayBuffer } = require('bun:ffi') as typeof import('bun:ffi');
    if (bytes.byteLength > 0xffffffff) throw new Error('Windows DPAPI input exceeds DATA_BLOB capacity');
    // Store the input blob and its payload in the same FFI buffer so both stay alive during the call.
    const input = new Uint8Array(BLOB_SIZE + Math.max(1, bytes.byteLength));
    input.set(bytes, BLOB_SIZE);
    const inputBlob = new DataView(input.buffer);
    const output = new Uint8Array(BLOB_SIZE);
    const outputBlob = new DataView(output.buffer);
    inputBlob.setUint32(0, bytes.byteLength, true);
    inputBlob.setBigUint64(BLOB_POINTER_OFFSET, BigInt(ptr(input, BLOB_SIZE)), true);

    // No machine-scope flag. A null description pointer also avoids an allocated description on decrypt.
    const success = api[operation](input, null, null, null, null, CRYPTPROTECT_UI_FORBIDDEN, output);
    const lastError = success ? undefined : api.GetLastError();
    input.fill(0, BLOB_SIZE);
    if (!success) throw new Error(`${operation} failed (Windows error ${lastError})`);
    const size = outputBlob.getUint32(0, true);
    const address = Number(outputBlob.getBigUint64(BLOB_POINTER_OFFSET, true)) as Pointer;
    if (!address) {
      if (size === 0) return new Uint8Array();
      throw new Error(`${operation} returned an invalid DATA_BLOB`);
    }
    try {
      return size === 0 ? new Uint8Array() : new Uint8Array(toArrayBuffer(address, 0, size)).slice();
    } finally {
      api.LocalFree(address);
    }
  }

  return {
    available: () => native() !== null,
    protect: bytes => transform('CryptProtectData', bytes),
    unprotect: bytes => transform('CryptUnprotectData', bytes),
  };
}

const dpapi = createDpapi();
export const { available, protect, unprotect } = dpapi;
