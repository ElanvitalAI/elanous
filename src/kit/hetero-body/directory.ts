import { randomUUID } from 'node:crypto';
import { CString, dlopen } from 'bun:ffi';
import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { normalize, sep } from 'node:path';

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function loadDirectoryFunctions() {
  const library = { darwin: 'libc.dylib', linux: 'libc.so.6' }[process.platform as 'darwin' | 'linux'];
  if (!library) throw new Error('Secure handoff directory access is unavailable on this platform');
  return dlopen(library, {
    openat: { args: ['i32', 'cstring', 'i32', 'i32'], returns: 'i32' },
    unlinkat: { args: ['i32', 'cstring', 'i32'], returns: 'i32' },
    mkdirat: { args: ['i32', 'cstring', 'u32'], returns: 'i32' },
    fdopendir: { args: ['i32'], returns: 'ptr' },
    readdir: { args: ['ptr'], returns: 'ptr' },
    closedir: { args: ['ptr'], returns: 'i32' },
    renameat: { args: ['i32', 'cstring', 'i32', 'cstring'], returns: 'i32' },
  }).symbols;
}

let directoryFunctions: ReturnType<typeof loadDirectoryFunctions> | undefined;

/** Operate under a directory descriptor so replacing a path component with a symlink cannot redirect I/O. */
export class HandoffDirectory {
  private readonly functions = directoryFunctions ??= loadDirectoryFunctions();

  constructor(private readonly fd: number) {}

  static open(trustedPath: string): HandoffDirectory {
    const fd = openSync(trustedPath, directoryFlags);
    try {
      return new HandoffDirectory(fd);
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }

  close(): void {
    closeSync(this.fd);
  }

  directory(path: string, create = false): HandoffDirectory {
    let current: HandoffDirectory = this;
    try {
      for (const component of path.split(sep)) {
        if (component === '.') continue;
        const name = singleComponent(component);
        let fd = this.functions.openat(current.fd, name, directoryFlags, 0);
        if (fd < 0 && create) {
          this.functions.mkdirat(current.fd, name, 0o700);
          fd = this.functions.openat(current.fd, name, directoryFlags, 0);
        }
        if (fd < 0) throw new Error(`Cannot open handoff directory: ${path}`);
        const next = new HandoffDirectory(fd);
        if (current !== this) current.close();
        current = next;
      }
      if (current === this) {
        const fd = this.functions.openat(this.fd, Buffer.from('.\0'), directoryFlags, 0);
        if (fd < 0) throw new Error('Cannot reopen handoff directory');
        return new HandoffDirectory(fd);
      }
      return current;
    } catch (error) {
      if (current !== this) current.close();
      throw error;
    }
  }

  entries(): string[] {
    const fd = this.functions.openat(this.fd, Buffer.from('.\0'), directoryFlags, 0);
    if (fd < 0) throw new Error('Cannot reopen handoff directory for enumeration');
    const stream = this.functions.fdopendir(fd);
    if (!stream) {
      closeSync(fd);
      throw new Error('Cannot enumerate handoff directory');
    }
    try {
      // offsetof(struct dirent, d_name) for the supported libc ABIs.
      const nameOffset = process.platform === 'darwin' ? 21 : 19;
      const names: string[] = [];
      for (let entry = this.functions.readdir(stream); entry; entry = this.functions.readdir(stream)) {
        const name = new CString(entry, nameOffset).toString();
        if (name !== '.' && name !== '..') names.push(name);
      }
      return names;
    } finally {
      this.functions.closedir(stream);
    }
  }

  readFile(path: string): Buffer {
    const parts = normalize(path).split(sep);
    const name = singleComponent(parts.pop() ?? '');
    const parent = this.directory(parts.join(sep) || '.');
    try {
      const fd = this.functions.openat(parent.fd, name, fileFlags, 0);
      if (fd < 0) throw new Error(`Cannot open handoff file: ${path}`);
      try {
        if (!fstatSync(fd).isFile()) throw new Error(`Expected a regular file: ${path}`);
        return readFileSync(fd);
      } finally {
        closeSync(fd);
      }
    } finally {
      parent.close();
    }
  }

  stage(): string {
    const name = `.handoff-${randomUUID()}`;
    if (this.functions.mkdirat(this.fd, singleComponent(name), 0o700) !== 0) {
      throw new Error('Cannot create a private handoff staging directory');
    }
    return name;
  }

  writeFile(path: string, bytes: Buffer): void {
    const parts = normalize(path).split(sep);
    const name = singleComponent(parts.pop() ?? '');
    const parent = this.directory(parts.join(sep) || '.', true);
    try {
      const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
      const fd = this.functions.openat(parent.fd, name, flags, 0o600);
      if (fd < 0) throw new Error(`Cannot create staged handoff file: ${path}`);
      try {
        // Set the final mode on the descriptor before writing any bytes.
        fchmodSync(fd, 0o600);
        writeFileSync(fd, bytes);
      } finally {
        closeSync(fd);
      }
    } finally {
      parent.close();
    }
  }

  discard(name: string): void {
    const child = this.directory(name);
    try {
      for (const entry of child.entries()) {
        if (this.functions.unlinkat(child.fd, singleComponent(entry), 0) !== 0) child.discard(entry);
      }
    } finally {
      child.close();
    }
    // AT_REMOVEDIR differs between the supported libc ABIs.
    const removeDirectory = process.platform === 'darwin' ? 0x80 : 0x200;
    if (this.functions.unlinkat(this.fd, singleComponent(name), removeDirectory) !== 0) {
      throw new Error(`Cannot remove handoff staging directory: ${name}`);
    }
  }

  publish(name: string, destination: HandoffDirectory, destinationName: string): void {
    if (this.functions.renameat(this.fd, singleComponent(name), destination.fd, singleComponent(destinationName)) !== 0) {
      throw new Error(`Cannot publish handoff directory: ${destinationName}`);
    }
  }
}

function singleComponent(name: string): Buffer {
  if (!name || name === '.' || name === '..' || name.includes(sep) || name.includes('\0')) {
    throw new Error('Invalid handoff path component');
  }
  return Buffer.from(`${name}\0`);
}
