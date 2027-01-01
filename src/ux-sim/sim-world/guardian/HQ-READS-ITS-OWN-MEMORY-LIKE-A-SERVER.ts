// HQ-READS-ITS-OWN-MEMORY-LIKE-A-SERVER (12-31): the world ledger said 0 GB free for HQ while about 45 were free. The guardian reads
// every other machine with one shell line (Linux MemAvailable, on a Mac free + inactive + speculative pages) and read its own computer
// with Node's freemem(), which on a Mac counts the «free» pages only. Work is placed by this number.
import assert from 'node:assert/strict';
import { localMemAvailGb, memGb } from '../../../kit/resource-facts/capacity.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-READS-ITS-OWN-MEMORY-LIKE-A-SERVER',
  title: 'The computer the guardian runs on says its free memory the way every server does',
  async run(ctx) {
    // a Mac like HQ at 20:25 on 31 December: 16 KB pages; 157,851 free, 3,359,818 inactive, 7,484 speculative
    const page = 16384, free = 157_851, inactive = 3_359_818, speculative = 7_484;
    const asAServer = String(Math.round((free + inactive + speculative) * page / 1024));   // what the shell line prints, in KB
    const own = localMemAvailGb(() => asAServer + '\n', () => free * page);
    // C1: the same number a server's reading gives for the same computer, not the «free» pages alone
    assert.equal(own, memGb(asAServer), 'C1: the own reading differs from a server\'s reading of the same numbers');
    assert.equal(own, 54);
    assert.ok(own > Math.round(free * page / 2 ** 30) + 40, 'C1: the scene\'s numbers do not tell the two ways apart');
    // E1: a reading that fails keeps the old number; it is never «nothing», because placement would then skip the computer
    for (const failed of [() => undefined, () => '', () => 'no such command', () => { throw new Error('no shell'); }])
      assert.equal(localMemAvailGb(failed as () => string | undefined, () => 8 * 2 ** 30), 8, 'E1: a failed reading did not fall back');
    ctx.recorder.event('hq.own-memory', { ownGb: own, freePagesOnlyGb: Math.round(free * page / 2 ** 30) });
    return { ok: true };
  },
}];
