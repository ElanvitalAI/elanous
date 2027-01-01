import { simWorldScenarios as supervisors } from '../supervisors/worktree-ref-delete-guard.js';
import type { SimWorldScenario } from '../types.js';

// The ops world registers this scene under its own id; the supervisors copy is WORKTREE-REF-DELETE-GUARD-SUPERVISORS (SCENE-IDS-ONE-WORLD).
export const simWorldScenarios: readonly SimWorldScenario[] = supervisors.map(scene => ({ ...scene, id: 'WORKTREE-REF-DELETE-GUARD' }));
