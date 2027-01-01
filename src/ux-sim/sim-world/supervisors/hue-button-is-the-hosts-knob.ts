import { simWorldScenarios as existing } from './elan-ask-run-fe0ae757-6cce-48ce-8a4d-940000005123-rest-open.js';
import type { SimWorldScenario } from '../types.js';

// Keep the existing real-door contract and its checks in one place.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...existing[0]!,
  id: 'HUE-BUTTON-IS-THE-HOSTS-KNOB',
  title: 'The wall button sends a drink or pauses screens',
}];