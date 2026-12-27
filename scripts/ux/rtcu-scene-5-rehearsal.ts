// Run on the authorized Windows or Mac test device (Mac: the harness supplies deps.mac with a reviewed Shortcut). The trusted local harness exports
// request, deps (real native host/runtime), and prepare (restore the starting UI).
// bun scripts/ux/rtcu-scene-5-rehearsal.ts <harness.ts> <receipt-root> <commit>
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rehearseRecipe, type RecipeRehearsalInput } from '../../src/rtcu/recipe-rehearsal.js';

if (import.meta.main) {
  const [harness, root, head] = process.argv.slice(2);
  if (!['win32', 'darwin'].includes(process.platform) || !harness || !root || !head)
    throw Error('Run on Windows or macOS with a trusted native harness, receipt directory, and commit');
  const setup = await import(pathToFileURL(resolve(harness)).href) as
    Pick<RecipeRehearsalInput, 'request' | 'deps' | 'mac' | 'prepare'>;
  const result = await rehearseRecipe({ request: setup.request, deps: setup.deps,
    ...(setup.mac && { mac: setup.mac }), prepare: setup.prepare,
    root: resolve(root), head, universe: 'real' });
  console.log(JSON.stringify(result));
  if (result.status !== 'pass') process.exitCode = 1;
}
