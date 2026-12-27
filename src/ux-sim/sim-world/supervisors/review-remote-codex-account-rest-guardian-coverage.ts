// A failed all-refused push must retain the account reasons for Guardian's host ledger.
import { join } from 'node:path';
import { pushFreshCodexMirrors } from '../../../kit/credential-keeper/remote-mirror.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-REMOTE-CODEX-ACCOUNT-REST-GUARDIAN-COVERAGE',
  title: 'All-refused Codex pushes retain account reasons',
  async run(ctx) {
    const errors: string[] = [];
    for (const host of ['review-a', 'review-b']) {
      try {
        await pushFreshCodexMirrors(['default', 'team'], {
          refused: () => 'policy', isLeaseHolder: () => true,
          read: () => { throw new Error('unexpected read'); },
          refresh: async () => { throw new Error('unexpected refresh'); },
          lockPath: account => join(ctx.universeRoot, host, account),
          deliver: () => { throw new Error('unexpected delivery'); }, minLeftH: 3,
        });
        errors.push('unexpected success');
      } catch (e) { errors.push(String(e)); }
    }
    ctx.recorder.event('mirror.refused', { errors });
    if (errors.some(e => !e.includes('default=policy-refused') || !e.includes('team=policy-refused'))) {
      return { ok: false, reason: 'missing account refusal', diff: JSON.stringify(errors) };
    }
    return { ok: true };
  },
}];
