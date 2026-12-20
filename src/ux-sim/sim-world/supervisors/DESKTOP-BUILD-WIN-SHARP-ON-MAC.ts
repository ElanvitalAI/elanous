// Exercise the desktop graph, including the cross-platform optional-dependency install.
import { simWorldScenarios as desktopGraph } from '../desktop/release-desktop-assets-in-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BUILD-WIN-SHARP-ON-MAC',
  title: 'Mac desktop build prepares Windows native dependencies and preserves both installer paths',
  run: ctx => desktopGraph[0]!.run(ctx),
}];
