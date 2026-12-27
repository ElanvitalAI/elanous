// Evidence for the remaining fixture repairs and the previously delivered product reader.
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldDevices, simWorldScenarios as remaining } from './main-types-ea2ab5e296a5-rest-remaining.js';

export { simWorldDevices };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-EA2AB5E296A5-REST-REMAINING-REST-REMAINING',
  title: 'Remaining fixture repairs and prior product reader',
  devices: ['MAIN-TYPES-EA2AB5E296A5-FAKE-CHECKOUT'],
  async run(ctx) {
    // The existing scene checks the required context member, all 59 fixture
    // readers and focused compiler diagnostics, then runs the prior proof.
    const outcome = await remaining[0]!.run(ctx);
    if (!outcome.ok) return simWorldFailure(`Remaining fixture proof failed: ${outcome.reason}`, outcome.diff);

    // Drive the actual reader against the prior proof's isolated fake checkout.
    const fake = ctx.device<{ root: string }>('MAIN-TYPES-EA2AB5E296A5-FAKE-CHECKOUT');
    const seen = new Set<string>();
    const read = productReader(fake.root, ctx.recorder, seen);
    if (read('src/fixture/example.ts') !== 'export const answer = 42;\n') {
      return simWorldFailure('Synthetic product read returned the wrong content', 'synthetic-content');
    }
    if (seen.size !== 1 || !seen.has('src/fixture/example.ts')) {
      return simWorldFailure('Synthetic product read was not recorded', 'synthetic-record');
    }
    let failed = false;
    try { read('src/fixture/missing.ts'); } catch { failed = true; }
    if (!failed) return simWorldFailure('Missing synthetic product was accepted', 'synthetic-missing');
    return { ok: true };
  },
}];
