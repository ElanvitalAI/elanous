// PREGATE-TSC-OVERLAY-JSON-IMPORT (0.4.12 P0): the changed-tsc declaration overlay (scripts/land/tsc-dts-overlay.ts) must resolve a
// relative JSON import the way the full tsc does.
//
// S: the overlay serves non-root modules as cached .d.ts and places tree files only under the land prefixes (src/ scripts/ types/ …).
// C: a cached .d.ts keeps its JSON import (`import rules from '../../../plugins/…/s2-declaration-rules.json'` — tsc emits the
//    import, not the literal type, wherever `typeof rules` is used). The JSON lived under plugins/, outside the placed prefixes, so
//    in the overlay `typeof rules` became `any` / `keyof any` and every importer root failed (16 diagnostics on clean PRs whose
//    exported-type change widened the check to s2-declaration-rules.test.ts · #45383 · #45384 12-12).
// A: (pure) find the relative `.json` specifiers in the placed sources and resolve them to tree paths; the overlay places those
//    JSON files too. Only what is imported is placed (never a whole extra prefix), so the program is unchanged except for the
//    modules the full tsc also reads.
import { posix } from 'node:path';

/** `.json` specifiers in a source text: `from '…json'` (import · export) · a bare `import '…json'` · `import('…json')` ·
 *  `require('…json')`. */
export function jsonImportSpecifiers(text: string): string[] {
  const out = new Set<string>();
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])([^'"\n]+\.json)\1/gu;
  for (const m of text.matchAll(re)) out.add(m[2]!);
  return [...out];
}

/** Tree-relative targets of the RELATIVE `.json` specifiers of `file` (package / bare specifiers resolve from node_modules). */
export function relativeJsonTargets(file: string, specifiers: readonly string[]): string[] {
  const dir = posix.dirname(file.split('\\').join('/'));
  return specifiers.filter((s) => s.startsWith('./') || s.startsWith('../'))
    .map((s) => posix.normalize(posix.join(dir, s)))
    .filter((p) => !p.startsWith('../') && p !== '..');
}

/** Every JSON file the given sources import relatively (deduplicated · sorted) — what the overlay must place beside them. */
export function overlayJsonImports(files: readonly string[], read: (file: string) => string | null): string[] {
  const out = new Set<string>();
  for (const file of files) {
    const text = read(file);
    if (text === null) continue;
    for (const target of relativeJsonTargets(file, jsonImportSpecifiers(text))) out.add(target);
  }
  return [...out].sort();
}
