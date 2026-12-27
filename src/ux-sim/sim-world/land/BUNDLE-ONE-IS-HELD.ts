import { join } from 'node:path';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BUNDLE-ONE-IS-HELD', title: 'A late hold or failed review holds only its own car', async run(ctx) {
  try {
    for (const mode of ['hold', 'review']) {
      const f = fixture(join(ctx.universeRoot, `${ctx.engine}-${mode}`), 3, mode), r = await f.run();
      assert(r.landed.length === 9 && !f.merged().includes(5), `${mode}: ${JSON.stringify(r)}`);
      assert(r.sentBack.length === 1 && r.sentBack[0]!.pr === 5 && r.sentBack[0]!.why.includes(mode === 'hold' ? 'late hold' : 'late review'), `${mode}: ${JSON.stringify(r.sentBack)}`);
    }
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
