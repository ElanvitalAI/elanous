import { join, isAbsolute } from 'node:path';
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { buildTree } from './doctor-remedy-publish.js';
import { packedServiceSmoke } from './packed-service-smoke.js';
import { errorResult, finishNode, nodeOutput, readGraphContext, type GraphContext } from './node-verdict.js';

export async function runPackedServiceNode(context: GraphContext, deps: {
  build?: typeof buildTree;
  smoke?: typeof packedServiceSmoke;
} = {}) {
  if (context.graphId !== 'release-loop' || context.nodeId !== 'packed-service') throw new Error('wrong release graph visit');
  const out = nodeOutput(context, 'prepare', 'out');
  if (!isAbsolute(out)) throw new Error('prepared directory must be absolute');
  const work = mkdtempSync(join(tmpdir(), 'release-win-tree-'));
  const target = join(out, 'elanous-tree.tgz');
  rmSync(target, { force: true });
  try {
    const archive = (deps.build ?? buildTree)(join(out, 'dist', 'elanous.tgz'), work, true);
    copyFileSync(archive, target);
  } finally { rmSync(work, { recursive: true, force: true }); }
  try { await (deps.smoke ?? packedServiceSmoke)(target); }
  catch (error) { rmSync(target, { force: true }); throw error; }
  return { outcome: 'ok' as const, verdict: 'pass' as const, archive: target, summary: 'Windows packed service answered after relocation' };
}

if (import.meta.main) {
  try { const context = readGraphContext(); process.exitCode = finishNode('packed-service', context.input.version, await runPackedServiceNode(context)); }
  catch (error) { console.error(error); process.exitCode = finishNode('packed-service', '', errorResult(error)); }
}
