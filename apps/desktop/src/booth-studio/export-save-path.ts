import { basename, join } from 'node:path';

export function exportSavePath(downloadsDir: string, saveFolder: string, requested: string, exists: (path: string) => boolean): string {
  const clean = basename(requested.replaceAll('\\', '/')).replace(/[^A-Za-z0-9._ ()-]/gu, '-').replace(/^\.+/u, '') || 'booth.png';
  const dot = clean.lastIndexOf('.');
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : '';
  const folder = join(downloadsDir, saveFolder);
  let candidate = join(folder, clean);
  for (let n = 2; exists(candidate); n += 1) candidate = join(folder, `${stem} (${n})${ext}`);
  return candidate;
}
