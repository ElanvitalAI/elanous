// NODE-SCRIPTS-START-COMPILED: a graph node's own script, started as `bin/elanous.mjs node-script src/<file>.ts <args>`. The compiled CLI holds the files
// that compiled-cli.yaml `entries` names, so such a node starts in 0.3 CPU seconds in place of 2 to 3. Without a compiled file the source runs, the same way.
import { join, resolve } from 'node:path';
import { NOT_STARTED, scriptLeftOut } from './directory-lease.js';

const STARTED = Symbol.for('elanous.node-script');
const ANSWERED = Symbol.for('elanous.node-script.answered');
type Started = { [STARTED]?: string; [ANSWERED]?: boolean };

/** `import.meta.main` for a script that may also be started through the CLI. */
export function startedHere(meta: { main: boolean; path: string }): boolean {
  const here = (process as Started)[STARTED] === meta.path;
  if (here) (process as Started)[ANSWERED] = true;
  return meta.main || here;
}

/** The script sees the argv it had as `bun <file> <args>`. */
export async function runNodeScript(root = resolve(import.meta.dir, '../..')): Promise<void> {
  const file = process.argv[3] ?? '';
  if (!/^src\/(?:[\w-]+\/)*[\w-]+\.ts$/u.test(file)) throw new Error(`node-script: ${file || 'no file'} is not a script under src/`);
  const path = join(root, file);
  if (scriptLeftOut(join(root, 'bin')) !== null) await import('../debug/log.js').then(l => l.debug.log('compiled-cli', 'script-from-source', { file, why: 'not in entries of graphs/policies/compiled-cli.yaml' }, { level: 'warn' })).catch(() => { /* observe only */ });
  (process as Started)[STARTED] = path;
  process.argv.splice(1, 3, path);
  await import(path);
  // The script compares its own path with the one written above. If they differ it does nothing, and a graph would read rc 0 as done.
  if (!(process as Started)[ANSWERED]) throw Object.assign(new Error(`node-script: ${file} was read but did not start (it does not know itself as ${path})`), { code: NOT_STARTED });
}
