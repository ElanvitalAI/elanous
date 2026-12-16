import { writeFileSync } from 'node:fs';

// Only downloads produce a local file. A drive prefix is not an scp host.
export function fakeScp(dst: string, bytes: string | Buffer, write = writeFileSync): void {
  const remote = /^[^\\/:]+:/.test(dst) && !/^[A-Za-z]:[\\/]/.test(dst);
  if (!remote) write(dst, bytes);
}
