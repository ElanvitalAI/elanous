import { closeSync, openSync } from 'node:fs';
import { win32 } from 'node:path';

// The kernel releases ownership on process exit. Sweepers must never create a
// missing marker, even if the directory was present when they listed it.
export function lockStage(stage: string, create: boolean): (() => void) | undefined {
  const file = stage + '.lock';
  try {
    const { dlopen } = require('bun:ffi') as typeof import('bun:ffi');
    if (process.platform === 'win32') {
      const root = process.env.SystemRoot;
      if (!root || !win32.isAbsolute(root)) return;
      const kernel = dlopen(win32.join(root, 'System32', 'kernel32.dll'), {
        CreateFileW: { args: ['buffer', 'u32', 'u32', 'ptr', 'u32', 'u32', 'ptr'], returns: 'i64' },
        CloseHandle: { args: ['i64'], returns: 'i32' },
      });
      // GENERIC_WRITE, no sharing, CREATE_NEW or OPEN_EXISTING.
      const handle = kernel.symbols.CreateFileW(Buffer.from(win32.toNamespacedPath(file) + '\0', 'utf16le'),
        0x40000000, 0, null, create ? 1 : 3, 0, null);
      if (handle === -1n) { kernel.close(); return; }
      return () => { kernel.symbols.CloseHandle(handle); kernel.close(); };
    }
    // POSIX hosts exercising the Windows repair use the same nonblocking lifetime.
    const libc = dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', {
      flock: { args: ['i32', 'i32'], returns: 'i32' },
    });
    try {
      const fd = openSync(file, create ? 'wx' : 'r+');
      if (libc.symbols.flock(fd, 2 | 4) === 0) return () => closeSync(fd); // LOCK_EX | LOCK_NB
      closeSync(fd);
    } finally { libc.close(); }
  } catch { /* Missing, busy or inaccessible: no authority to sweep. */ }
}
