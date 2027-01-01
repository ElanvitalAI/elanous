// The contract's scene uses the existing phone and tool-free turn proof.
import { simWorldScenarios as transform } from './translate-fix-shorten-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRANSLATE-FIX-SHORTEN',
  title: 'Text actions transform pasted orders without tools',
  run: (ctx) => transform[0]!.run(ctx),
}];
