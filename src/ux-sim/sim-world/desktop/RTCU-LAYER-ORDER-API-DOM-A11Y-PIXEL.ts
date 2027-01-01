// The desktop contract uses the same real recipe-runner proof and edge cases as the ops world.
import { simWorldScenarios as opsScenarios } from '../ops/rtcu-layer-order-api-dom-a11y-pixel.js';

export const simWorldScenarios = opsScenarios.map(scenario => ({
  ...scenario,
  id: 'DESKTOP-RTCU-LAYER-ORDER-API-DOM-A11Y-PIXEL',
}));
