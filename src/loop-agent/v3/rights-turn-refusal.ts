import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { listChecklist } from '../../release-loop/checklist.js';

export interface SceneScanPort {
  read(path: string): string;
  imports(text: string): readonly { path: string }[];
}
const defaultPort: SceneScanPort = {
  read: path => readFileSync(path, 'utf8'),
  imports: text => new Bun.Transpiler({ loader: 'tsx' }).scanImports(text),
};
export type SceneEvidenceCache = Map<string, boolean>;

/** Evidence whose change can make a refused cell worth attempting again. The cache belongs to one turn. */
export function refusalEvidence(root: string, rosterRoot: string | undefined, cell: string, version: string, reason: string, cache: SceneEvidenceCache = new Map(), port: SceneScanPort = defaultPort) {
  const file = /No sim scene imports\s+([^\s,·]+)/u.exec(reason)?.[1] ?? '';
  const abs = resolve(root, file);
  const safe = !!file && abs.startsWith(resolve(root) + sep);
  let content = '';
  if (safe) { try { content = readFileSync(abs, 'utf8'); } catch { content = '(missing)'; } }
  let item: ReturnType<typeof listChecklist>['items'][number] | undefined;
  try { item = listChecklist(version, rosterRoot).items.find(x => x.id === cell); } catch { /* unreadable is not proof of a change */ }
  const text = JSON.stringify(item ? [item.title, item.body, item.doneCriterion, item.refs, item.dataPointer] : null);
  let imported = safe ? cache.get(abs) : false;
  if (safe && imported === undefined) {
    imported = false;
    const name = basename(abs).replace(/\.[cm]?[jt]sx?$/u, '');
    const stem = (x: string) => x.replace(/\.[cm]?[jt]sx?$/u, '');
    function scan(dir: string): void {
      if (imported || !existsSync(dir)) return;
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, ent.name);
        if (ent.isDirectory()) scan(path);
        else if (/\.[cm]?[jt]sx?$/u.test(ent.name)) {
          try {
            const source = port.read(path);
            if (!source.includes(name)) continue;
            if (port.imports(source).some(ref => ref.path.startsWith('.') && stem(resolve(dirname(path), ref.path)) === stem(abs))) imported = true;
          } catch { /* unreadable or invalid scene is not proof */ }
        }
      }
    }
    scan(join(root, 'src/ux-sim/sim-world'));
    cache.set(abs, imported);
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([content, text, imported])).digest('hex');
  return { file, fingerprint, owner: item?.owner ?? '' };
}
