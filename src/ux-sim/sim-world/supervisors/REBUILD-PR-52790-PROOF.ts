// REBUILD-PR-52790-PROOF — PR-LEAD gets a read seat even when implementation capacity is exhausted.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { prLeadReadSeatProof } from '../fleet/pr-triage-fleet-organ.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-52790-PROOF',
  title: 'PR-LEAD dispatches a protected read-only seat when the fleet has no room',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'rebuild-52790-'));
    try {
      const failure = await prLeadReadSeatProof(root);
      if (failure) return simWorldFailure(failure);
      ctx.recorder.event('pr-lead.read-seat', { capacity: 0, protected: true });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
