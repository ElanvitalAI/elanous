// Synthetic reproduction of the POLICY-CONSTANTS-RATCHET at its real scan/growth entry.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { growth, scanRepo } from '../../../../scripts/ratchets/policy-constants.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-1582A2507430-PROOF',
  title: 'Policy constants ratchet detects new thresholds',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'policy-proof', 'src', 'kit', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'graph-nodes.ts');
    const baseline = { threshold: {}, place: {} };
    writeFileSync(file, 'export const value = 1;\n');
    const clean = growth(scanRepo(join(ctx.universeRoot, 'policy-proof')), baseline);
    writeFileSync(file, 'export const RETRY_LIMIT = 1;\n');
    const violation = growth(scanRepo(join(ctx.universeRoot, 'policy-proof')), baseline);
    ctx.recorder.event('policy-ratchet.synthetic', { clean, violation });
    if (JSON.stringify(clean) !== '[]' || JSON.stringify(violation) !== '["src/kit/fleet-conductor/graph-nodes.ts: threshold 1 > 0"]') {
      return simWorldFailure('policy ratchet result differs', `clean=${JSON.stringify(clean)} violation=${JSON.stringify(violation)}`);
    }
    return { ok: true };
  },
}];
