/** Small files only this person may read: the backup identity, the member session and whose vault this is. */
import { chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { syncParentDirectory } from '../platform/durable-dir.js';
import { openToOthers } from '../platform/private-mode.js';

export function privateText(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stat.isFile() || openToOthers(stat.mode) || (uid !== undefined && stat.uid !== uid))
      throw new Error('BACKUP_PRIVATE_FILE_REQUIRED');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function writeBackupPrivate(path: string, text: string, sync = fsyncSync): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try { writeFileSync(fd, text); sync(fd); } finally { closeSync(fd); }
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
    syncParentDirectory(path, { fsync: sync });
  }
  finally { if (existsSync(temporary)) unlinkSync(temporary); }
}
