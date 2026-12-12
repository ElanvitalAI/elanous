import { simWorldScenarios as desktopScenarios } from '../desktop/design-model-core-event.js';
import type { SimWorldScenario } from '../types.js';

const [designBoardEvent] = desktopScenarios;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-MODEL-CORE-4',
    title: 'Retry a failed board write and verify persisted frames and links',
    run: designBoardEvent.run,
  },
];
