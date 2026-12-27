import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archivedPaths, mainSrcEntries, outside, relativeClosure, type Files } from '../../../land-guard/archive-deps.js';
import { simWorldScenarios as priorScenes } from './land-guard-archive-deps.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const guardEntry = 'src/land-guard/stale-base-revert.ts';
const dependency = 'src/git-fs/origin-url.ts';

/** Exercise the same closure walker with the incident's missing path and an unreadable dependency. */
export function archiveFailureEvidence(files: Files, paths: readonly string[], entry: string) {
  const missing = outside(paths.filter(path => path !== 'src/git-fs'), relativeClosure(files, entry).files);
  let readFailure = '';
  try {
    relativeClosure({ ...files, read: path => {
      if (path === dependency) throw new Error(`Injected dependency read failure: ${path}`);
      return files.read(path);
    } }, entry);
  } catch (error) {
    readFailure = error instanceof Error ? error.message : String(error);
  }
  return { missing, readFailure };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-LAND-GUARD-ARCHIVE-DEPS',
  title: 'Main guard archive keeps its import closure',
  async run(ctx) {
    const graph = readFileSync(join(root, 'graphs/ops/direct-land.yaml'), 'utf8');
    const paths = archivedPaths(graph);
    const entries = mainSrcEntries(graph);
    const disk: Files = { exists: p => existsSync(join(root, p)), read: p => readFileSync(join(root, p), 'utf8') };
    const closure = entries.map(entry => ({ entry, ...relativeClosure(disk, entry) }));
    const missing = closure.flatMap(c => outside(paths, c.files).map(file => `${c.entry} → ${file}`));
    const unresolved = closure.flatMap(c => c.unresolved);
    ctx.recorder.event('promise-archive-closure', { paths, entries, missing, unresolved });
    if (!paths.length || !entries.length || missing.length || unresolved.length)
      return { ok: false, reason: 'Archive closure mismatch', diff: `Expected nonempty archive paths and entries, no missing or unresolved imports; observed ${JSON.stringify({ paths, entries, missing, unresolved })}` };
    const faults = archiveFailureEvidence(disk, paths, guardEntry);
    ctx.recorder.event('promise-archive-faults', faults);
    if (!faults.missing.includes(dependency) || faults.readFailure !== `Injected dependency read failure: ${dependency}`)
      return simWorldFailure(JSON.stringify(faults), 'Archive fault checks did not fail as expected');
    // Preserve the original scratch-repository, ratchet, and train checks.
    const prior = priorScenes.find(s => s.id === 'LAND-GUARD-ARCHIVE-DEPS');
    if (!prior) return simWorldFailure('Expected LAND-GUARD-ARCHIVE-DEPS in the original archive scenes; it was missing', 'Original archive scene missing');
    const result = await prior.run(ctx);
    if (!result.ok) return result;

    return { ok: true };
  },
}];
