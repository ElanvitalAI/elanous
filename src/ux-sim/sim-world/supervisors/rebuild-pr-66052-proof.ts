// REBUILD-PR-66052-PROOF — Installer leaves no obsolete cache copies.
// The guardian scene drives scripts/install.sh against a synthetic private cache and checks
// current/previous retention, obsolete removal, ownership boundaries, and failure recovery.
import { simWorldScenarios as guardian } from '../guardian/promise-kept-install-leaves-no-old-copies.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REBUILD-PR-66052-PROOF',
    title: 'Installer leaves no obsolete cache copies',
    run: guardian[0]!.run,
  },
];
