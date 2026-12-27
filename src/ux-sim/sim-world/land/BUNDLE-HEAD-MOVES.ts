import { join } from 'node:path';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BUNDLE-HEAD-MOVES', title: 'A changed head cannot pass the merge door', async run(ctx) {
  try {
    const f = fixture(join(ctx.universeRoot, `${ctx.engine}-head`), 3, 'head'), r = await f.run();
    assert(r.landed.length === 9 && !f.merged().includes(5) && r.sentBack.length === 1 && r.sentBack[0]!.pr === 5, JSON.stringify(r));
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
