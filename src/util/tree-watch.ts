// TREE-WATCH-IN-TURNS — everything below a folder is watched without stopping the program that asks.
//
// S: `fs.watch(…, { recursive: true })` is one call. C: only macOS and Windows have the system do it; on Linux the runtime reads every folder below and
// watches it before the call returns. 12-28: a pane in a folder with tens of thousands of folders kept the els server in that call for longer than its
// clients wait, and every view said «reconnecting». A: on Linux the folders are read one at a time between the program's other work.
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { liveWatch, type LiveListener, type LiveWatcher } from './live-watch.js';

export interface TreeWatcher extends LiveWatcher {
  /** Everything that was below the root at the start is watched now (or the watch is closed). */
  readonly ready: Promise<void>;
}

/** Watch `root` and all below it; names are told relative to `root`. The first watch is made before this returns, so its error is the caller's.
 *  On Linux a folder that is a checkout of its own is left out: Git does not look into it either. */
export function watchTree(root: string, listener: LiveListener, platform: NodeJS.Platform = process.platform): TreeWatcher {
  if (platform === 'darwin' || platform === 'win32') {
    const whole = liveWatch(root, { recursive: true, persistent: false }, listener);
    const handle: TreeWatcher = { ready: Promise.resolve(), close: () => { whole.close(); }, on(event, tell) { whole.on(event, tell); return handle; } };
    return handle;
  }
  const watchers = new Map<string, LiveWatcher>();
  const waiting = [root];
  let closed = false, walking = false, taken = false;
  const drop = (dir: string): void => { watchers.get(dir)?.close(); watchers.delete(dir); };
  const add = (dir: string): void => {
    const watcher = liveWatch(dir, { persistent: false }, (event, file) => {
      listener(event, file === null ? null : relative(root, join(dir, file)));
      if (event !== 'rename' || file === null || closed) return;
      const path = join(dir, file);               // a folder that came, went or was replaced
      for (const seen of [...watchers.keys()]) if (seen === path || seen.startsWith(`${path}/`)) drop(seen);
      waiting.push(path); void walk();
    });
    watcher.on('error', () => drop(dir));
    watchers.set(dir, watcher);
  };
  const walk = async (): Promise<void> => {
    if (walking) return;
    walking = true;
    while (!closed && waiting.length > 0) {
      const dir = waiting.shift()!;
      const list = () => readdir(dir, { withFileTypes: true }).catch(() => null);         // null: a file, or gone again
      let entries = await list();
      if (closed || !entries || entries.some(entry => entry.name === '.git')) continue;
      if (!watchers.has(dir)) try { add(dir); } catch { continue; /* gone, or the system has no watch left: the last answer stays */ }
      entries = await list() ?? [];                                                       // again: what came before the watch
      if (closed) break;
      if (taken) for (const entry of entries) listener('rename', relative(root, join(dir, entry.name)));   // a later folder: written before it was watched
      for (const entry of entries) if (entry.isDirectory() && !watchers.has(join(dir, entry.name))) waiting.push(join(dir, entry.name));
      await new Promise<void>(resolve => { setImmediate(resolve); });
    }
    walking = false;
  };
  add(root);
  const ready = walk().then(() => { taken = true; });
  const handle: TreeWatcher = {
    ready,
    close() { closed = true; for (const dir of [...watchers.keys()]) drop(dir); },
    on(_event, tell) { watchers.get(root)?.on('error', tell); return handle; },
  };
  return handle;
}
