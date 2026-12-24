// Which graph is ours, and whether the run around it is. One rule for every door that a graph of a plugin, a member or a copy must not open:
// the real file is in graphs/ of this package and holds exactly the text that runs. Nothing in the text can say so.
// An install puts a new package beside the old one (versions/<id>/node_modules/elanous) and a run goes on with the text it began with, so the graphs/ of
// a package that was installed here before counts as well.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { defaultGraphsDir } from '../self-implement/graphs-dir.js';

const holds = (file: string, source: string): boolean => { try { return readFileSync(file).equals(Buffer.from(source, 'utf8')); } catch { return false; } };

/** The shipped file with this text, or undefined. A file that cannot be read is not ours. */
export function shippedGraphFile(path: string, source: string, graphs: string = defaultGraphsDir()): string | undefined {
  try {
    const real = realpathSync(path), ours = realpathSync(graphs), inOurs = real.startsWith(ours + sep);
    if (inOurs && holds(real, source)) return real;
    const place = /^(.*[/\\]versions)[/\\][^/\\]+([/\\]node_modules[/\\]elanous[/\\]graphs)$/u.exec(ours);
    if (!place) return undefined;
    const [, versions, inside] = place as unknown as [string, string, string], here = /^[/\\][^/\\]+/u.exec(real.startsWith(versions + sep) ? real.slice(versions.length) : '')?.[0];
    if (!inOurs && !(here && real.startsWith(versions + here + inside + sep))) return undefined;
    if (holds(real, source)) return real;
    const rel = relative(inOurs ? ours : versions + here! + inside, real);
    // The path can lead to the package of today while the run has the text of an older one (`current`).
    for (const id of readdirSync(versions)) {
      const root = join(versions, id) + inside, file = join(root, rel);
      if (holds(file, source) && realpathSync(file).startsWith(realpathSync(root) + sep)) return realpathSync(file);
    }
  } catch { /* a file that is missing or cannot be read is not ours */ }
  return undefined;
}

/** The run that is under way in this call, and whether it and all runs around it are ours. A run started inside it, also by a handler, reads this. */
export interface RunOrigin { ours?: boolean }
const around = new AsyncLocalStorage<RunOrigin>();
export const originAround = (): RunOrigin | undefined => around.getStore();
export const insideRun = <T>(origin: RunOrigin, work: () => T): T => around.run(origin, work);
