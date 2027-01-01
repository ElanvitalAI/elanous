// MAKER-SEES-AN-OUTSIDE-AI-WITHOUT-A-MODEL-NAME — the existing document-maker scene includes the provider-only ACP case.
import { simWorldScenarios as documentMakerScenarios } from './a-document-maker-can-start.js';
import type { SimWorldScenario } from '../types.js';

const documentMakerScene = documentMakerScenarios[0]!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...documentMakerScene,
  id: 'MAKER-SEES-AN-OUTSIDE-AI-WITHOUT-A-MODEL-NAME',
  title: 'A document maker recognizes ACP Claude without a model name',
}];
