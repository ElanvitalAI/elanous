// The recovery scene uses the shipped GRID-RECIPE-TYPE-FIX captain path; its stable
// promise name is the scene reference used by the fleet outcome record.
import { simWorldScenarios as gridRecipeScenarios } from './grid-recipe-type-fix.js';
import type { SimWorldScenario } from '../types.js';

const id = 'PROMISE-KEPT-GRID-RECIPE-TYPE-FIX';
const gridRecipe = gridRecipeScenarios[0]!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'An unfinished type-fix lists every file with its reason',
  async run(ctx) {
    return gridRecipe.run(ctx);
  },
}];
