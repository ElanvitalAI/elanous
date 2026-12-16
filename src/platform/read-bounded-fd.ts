import { readSync } from 'node:fs';

/** Read through EOF or one byte past the limit, even on short reads or growth after fstat. */
export function readBoundedFd(fd: number, limit: number): Buffer {
  const buffer = Buffer.alloc(limit + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const count = readSync(fd, buffer, offset, buffer.length - offset, null);
    if (count === 0) return buffer.subarray(0, offset);
    offset += count;
  }
  throw new Error('file exceeds byte limit');
}
