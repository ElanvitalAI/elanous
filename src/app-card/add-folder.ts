import { lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isSecretOrSourceDataPath } from '../nexus/apps/app-template-fork.js';

/** Fail closed before any folder is copied or published. Never follow links into other trees. */
export function inspectStaticFolder(folder: string): void {
  const root = resolve(folder);
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('The source must be a folder, not a link');
  let hasIndex = false;
  const visit = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (isSecretOrSourceDataPath(path)) throw new Error(`Refused key-like or private file: ${JSON.stringify(path)}`);
      const stat = lstatSync(join(dir, name));
      if (stat.isSymbolicLink()) throw new Error(`Refused symbolic link: ${JSON.stringify(path)}`);
      if (stat.isDirectory()) visit(join(dir, name), path);
      else if (!stat.isFile()) throw new Error(`Refused non-regular file: ${JSON.stringify(path)}`);
      else if (path === 'index.html') hasIndex = true;
    }
  };
  visit(root, '');
  if (!hasIndex) throw new Error('Missing index.html. You can make one page that lists the files and add the folder again.');
}
