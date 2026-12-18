import { runPlacementScene } from '../desktop/atelier-weave-card-place-render.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ATELIER-WEAVE-CARD-PLACE-RENDER-SELECTED',
    title: "Canvas places the generated GLB and renders a booth PNG through the shared MCP command",
    run: ctx => runPlacementScene(ctx, 'render'),
  },
];
