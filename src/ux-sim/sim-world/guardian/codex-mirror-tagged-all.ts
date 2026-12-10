// CODEX-MIRROR-TARGETS-DROP-TAGGED-HOST-2 — Real mirror target entry point includes both tagged hosts.
import type { SimWorldScenario } from '../types.js';
import { executeCodexMirrorTaggedTargets } from './codex-mirror-tagged-targets.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CODEX-MIRROR-TAGGED-ALL',
    title: 'Real mirror target entry point includes both tagged hosts',
    run: executeCodexMirrorTaggedTargets,
  },
];
