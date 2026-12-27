import { join } from 'node:path';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BUNDLE-HAND-LANDS-BETWEEN', title: 'A hand landing touching car six sends that car back', async run(ctx) {
  try {
    const f = fixture(join(ctx.universeRoot, `${ctx.engine}-hand`), 3, 'hand'), r = await f.run();
    assert(r.landed.length === 9 && !f.merged().includes(6) && r.sentBack.length === 1 && r.sentBack[0]!.pr === 6, JSON.stringify(r));
    assert(f.checks.filter(pr => pr !== 6).length === 9, `rechecked other cars: ${f.checks}`);
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
