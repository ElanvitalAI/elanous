import { lstatSync } from 'node:fs';
import { join } from 'node:path';

/** Recheck at each write boundary so removing the marker resumes work without a restart. */
export function hqWriteFrozen(stateRoot: string): boolean {
  try {
    lstatSync(join(stateRoot, 'hq', 'WRITE-FREEZE'));
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}
