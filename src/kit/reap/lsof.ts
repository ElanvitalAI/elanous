import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** lsof lives in /usr/sbin on macOS, and a background job's PATH often has no /usr/sbin: the headquarters' clean-up of 12-21 refused with
 *  «Executable not found in $PATH». The PATH first, then the places where it is known to be. */
export const lsofBin = (path = process.env.PATH ?? '', exists: (file: string) => boolean = existsSync): string =>
  path.split(':').some(dir => dir && exists(join(dir, 'lsof'))) ? 'lsof' : ['/usr/sbin/lsof', '/usr/bin/lsof'].find(file => exists(file)) ?? 'lsof';
