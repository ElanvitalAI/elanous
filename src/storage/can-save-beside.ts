import { closeSync, openSync, renameSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';

/** Can a file beside `path` be made and renamed, as the store does it? A real try: nothing stays, and `path` itself is not touched. */
export function canBeSavedBeside(path: string): boolean {
  const from = `${path}.${randomUUID()}.tmp`, to = `${from}.try`;
  try {
    closeSync(openSync(from, 'wx', 0o600));
    renameSync(from, to);
    unlinkSync(to);
    return true;
  } catch (error) {
    for (const left of [from, to]) { try { unlinkSync(left); } catch { /* it was never made */ } }
    debug.log('auth.store', 'cannot-be-saved-here', { code: (error as NodeJS.ErrnoException).code ?? 'unknown' }, { level: 'warn' });
    return false;
  }
}
