import { simWorldScenarios as landScenarios } from '../land/ready-head-always-has-a-check-rest-e2.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the land scene so the supervisor proof exercises the same fresh,
// stale, unreadable, and mid-tick expiry boundaries rather than a mock copy.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-59058-PROOF',
  title: 'Ready head check inventory boundaries',
  run: ctx => landScenarios[0]!.run(ctx),
}];
