import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldRecorder, SimWorldScenarioContext } from '../types.js';

/** The same real product reader and complete context used when desktop scenes are run directly in tests. */
export function desktopTestContext(scenarioId: string, recorder: SimWorldRecorder): SimWorldScenarioContext {
  return {
    world: 'desktop', scenarioId, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
    device: () => { throw new Error('no device'); },
    readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
    recorder,
  };
}
