// The ELS server owns these markers. A view watches only its own directory,
// even when hidden, so the first viewer can wake it without polling.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { liveWatch, type LiveWatcher } from '../util/live-watch.js';
import { join } from 'node:path';
import type { BoardVisibility } from '../tui/board-terminal.js';

export const LOOP_VIEW_VISIBILITY_DIR = 'ELANOUS_LOOP_VIEW_VISIBILITY_DIR';
const marker = (dir: string) => join(dir, 'visible');

export function loopViewVisibility(dir: string): BoardVisibility {
  return {
    subscribe(report) {
      const update = () => report(existsSync(marker(dir)));
      // Subscribe before reading so a change during startup cannot be lost.
      let watcher: LiveWatcher;
      try { watcher = liveWatch(dir, { persistent: false }, update); }
      catch (error) {
        report((error as NodeJS.ErrnoException).code !== 'ENOENT');
        return () => {};
      }
      watcher.on('error', () => { watcher.close(); report(existsSync(dir)); });
      update();
      return () => watcher.close();
    },
  };
}

export function createLoopViewVisibility(root: string, onError: (error: unknown) => void) {
  const panes = new Map<string, { dir: string; viewers: number }>();
  return {
    register(pane: string): string | undefined {
      const dir = join(root, pane);
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        // A restarted server has no attached viewers until they reconnect.
        rmSync(marker(dir), { force: true });
        panes.set(pane, { dir, viewers: 0 });
        return dir;
      } catch (error) { onError(error); }
    },
    attach(pane: string): (() => void) | undefined {
      const entry = panes.get(pane);
      if (!entry) return undefined;
      if (++entry.viewers === 1) {
        try { writeFileSync(marker(entry.dir), '', { mode: 0o600 }); }
        catch (error) { onError(error); }
      }
      let detached = false;
      return () => {
        if (detached || panes.get(pane) !== entry) return;
        detached = true;
        if (--entry.viewers === 0) {
          try { rmSync(marker(entry.dir), { force: true }); }
          catch (error) { onError(error); }
        }
      };
    },
    remove(pane: string): void {
      const entry = panes.get(pane);
      panes.delete(pane);
      if (!entry) return;
      try { rmSync(entry.dir, { recursive: true, force: true }); }
      catch (error) { onError(error); }
    },
  };
}
