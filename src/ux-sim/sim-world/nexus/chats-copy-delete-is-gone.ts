import { join } from 'node:path';
import { forgetCopy, type CopyCall } from '../../../session/locked-copy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-COPY-DELETE-IS-GONE',
  title: 'A failed server listing cannot confirm deletion',
  async run(ctx) {
    const call: CopyCall = async () => new Response(null, { status: 404 });
    const observed = await forgetCopy({ copyId: join(ctx.universeRoot, 'copy'), call });
    if (observed.removed !== 0 || observed.left !== 1) return simWorldFailure(`expected removed 0 and left 1 after a failed listing, observed ${JSON.stringify(observed)}`, 'failed listing was treated as deletion');
    return { ok: true };
  },
}];
