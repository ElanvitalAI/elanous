import { simWorldScenarios as supervisors } from '../supervisors/local-git-skip-missing-pr-ref.js';
import type { SimWorldScenario } from '../types.js';

// The ops world registers this scene under its own id; the supervisors copy is LOCAL-GIT-SKIP-MISSING-PR-REF-SUPERVISORS (SCENE-IDS-ONE-WORLD).
export const simWorldScenarios: readonly SimWorldScenario[] = supervisors.map(scene => ({ ...scene, id: 'LOCAL-GIT-SKIP-MISSING-PR-REF' }));
