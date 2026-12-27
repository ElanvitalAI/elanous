import type { SimWorldScenarioContext } from '../types.js';

export function createDesktopScenarioContext(
  scenarioId: string,
  recorder: SimWorldScenarioContext['recorder'],
  readProduct: SimWorldScenarioContext['readProduct'],
): SimWorldScenarioContext {
  return {
    world: 'desktop',
    scenarioId,
    engine: 'legacy',
    seed: 1,
    universeRoot: '',
    random: () => 0,
    device<T>(): T {
      throw new Error('no device');
    },
    readProduct,
    recorder,
  };
}
