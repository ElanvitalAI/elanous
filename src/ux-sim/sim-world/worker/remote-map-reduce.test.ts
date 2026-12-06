import { expect, test } from 'bun:test';
import { kinds, runCase, sizes } from './remote-map-reduce.js';

for (const kind of kinds) {
  for (const size of sizes) {
    test(`remote map-reduce · ${kind} parent · ${size} input`, async () => {
      expect(await runCase({ event: () => {} }, kind, size)).toEqual({ ok: true });
    });
  }
}
