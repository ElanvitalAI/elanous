import { dirname, join, normalize } from 'node:path';

const scanner = new Bun.Transpiler({ loader: 'ts' });

/** The pathspecs fetch-main unpacks (`git archive "$M" <paths…> | tar`). */
export function archivedPaths(text: string): string[] {
  const m = /git archive "\$M" ([^|>]+)[|>]/.exec(text);
  return m ? m[1]!.trim().split(/\s+/) : [];
}
/** The entry modules later nodes run from the unpacked main (`$OPS_RUN_DIR/main-src/<path>`). */
export function mainSrcEntries(text: string): string[] {
  return [...new Set([...text.matchAll(/main-src\/([A-Za-z0-9_./-]+\.ts)/g)].map(m => m[1]!))];
}

export type Files = { exists(path: string): boolean; read(path: string): string };

/** Repo-relative files reachable from `entry` through every relative import kind · relative specifiers that resolve to no file. */
export function relativeClosure(files: Files, entry: string): { files: string[]; unresolved: string[] } {
  const seen = new Set<string>(); const unresolved: string[] = []; const stack = [entry];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { path: spec } of scanner.scanImports(files.read(file))) {
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const base = normalize(join(dirname(file), spec));
      const hit = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base, `${base}.ts`, join(base, 'index.ts')].find(p => files.exists(p));
      if (hit) stack.push(hit); else unresolved.push(`${file} → ${spec}`);
    }
  }
  return { files: [...seen].sort(), unresolved };
}
export const outside = (paths: readonly string[], fs: readonly string[]) => fs.filter(f => !paths.some(p => f === p || f.startsWith(`${p}/`)));

