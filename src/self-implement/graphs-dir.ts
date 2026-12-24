import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** graphs/ of this package. A module of its own: the readers of a graph file need the place, and the harness templates are read with those readers while they load. */
export function defaultGraphsDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'graphs');
}
