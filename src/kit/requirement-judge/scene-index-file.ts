/**
 * SCENE-LIST-KEPT: the registered scenes, kept between processes.
 * S: 12-29 — the list is the same until a scene file changes, and every process that asks for it read and parsed about 17,000 small files: 2.8 CPU-seconds
 *    and 13.5 s of waiting on the busy headquarters, in each round of the judge, each review and each facts worker.
 * A: the list is written beside a mark of every file it was read from (name, file number, size, both change times) and of the code that reads them.
 *    A list is used only while that mark is the same: one changed, added or removed file, or another reader, and everything is read again.
 *    Only a complete list is kept (no bad row, no unread world), and only when the files were the same before and after the reading.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** One world's rows as the index is built from them. */
export type SceneRows = ReadonlyArray<readonly [world: string, rows: ReadonlyArray<{ readonly id: string; readonly module?: string; readonly tools?: readonly string[] }>]>;
/** Where a list is kept. `mark` is asked before and after the reading; null = the files cannot be marked, so nothing is kept. */
export interface SceneStore { mark(worlds: readonly string[]): string | null; read(mark: string): SceneRows | null; write(mark: string, rows: SceneRows): void }

const KEEP_FILES = 6; // not-policy: one list for each installed version or checkout in use; older ones are dead weight

/** Everything the pack loader reads or lists under `root`, and the loader itself. */
function sceneFilesMark(root: string, worlds: readonly string[]): string | null {
  const hash = createHash('sha256').update(JSON.stringify([resolve(root), worlds]));
  const file = (path: string): void => {
    const s = statSync(path, { bigint: true });
    hash.update(`${path}\0${s.ino}\0${s.size}\0${s.mtimeNs}\0${s.ctimeNs}\n`);
  };
  const folder = (dir: string, wanted: string): string[] => {
    const inside: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isDirectory()) inside.push(entry.name);
      else if (entry.name.endsWith(wanted)) file(join(dir, entry.name));
    }
    return inside;
  };
  try {
    folder(root, '.yaml');
    for (const [name, wanted] of [['packs', '.yaml'], ['expect', '.json']] as const) {
      for (const world of folder(join(root, name), wanted)) folder(join(root, name, world), wanted);
    }
    // Of a scene's module only the name is asked for. The files beside the module folders are the loader.
    const modules = join(root, '../sim-world');
    for (const world of folder(modules, '.ts')) hash.update(`${world}\0${readdirSync(join(modules, world)).sort().join('\0')}\n`);
    file(import.meta.path);
    file(join(import.meta.dir, 'sim-evidence-scenes.ts'));
    return hash.digest('hex');
  } catch { return null; }
}

/** Lists under `<stateRoot>/cache/scene-list`. Everything here is best effort: what cannot be kept is read again. */
export function sceneListStore(root: string, stateRoot: () => string): SceneStore {
  const dir = () => join(stateRoot(), 'cache', 'scene-list');
  const at = (mark: string) => join(dir(), `${mark}.json`);
  return {
    mark: worlds => sceneFilesMark(root, worlds),
    read(mark) {
      try {
        const kept = JSON.parse(readFileSync(at(mark), 'utf8')) as { mark?: string; rows?: SceneRows };
        return kept.mark === mark && Array.isArray(kept.rows) ? kept.rows : null;
      } catch { return null; }
    },
    write(mark, rows) {
      const draft = `${at(mark)}.${process.pid}.tmp`;
      try {
        mkdirSync(dir(), { recursive: true });
        writeFileSync(draft, JSON.stringify({ mark, rows }));
        renameSync(draft, at(mark));
        const lists = readdirSync(dir()).map(name => ({ name, at: statSync(join(dir(), name)).mtimeMs })).sort((a, b) => b.at - a.at);
        for (const old of lists.slice(KEEP_FILES)) rmSync(join(dir(), old.name), { force: true });
      } catch { rmSync(draft, { force: true }); }
    },
  };
}
