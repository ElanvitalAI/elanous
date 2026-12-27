import { join } from 'node:path';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BUNDLE-TEN-IN-A-ROW', title: 'Ten cars prepare together and merge one at a time', async run(ctx) {
  try {
    const f = fixture(join(ctx.universeRoot, `${ctx.engine}-ten`));
    const result = await f.run();
    assert(result.landed.length === 10, `landed: ${JSON.stringify(result)}`);
    assert(new Set(f.merged()).size === 10 && f.merged().length === 10, 'a car was lost or landed twice');
    assert(f.peak() >= 2 && f.peak() <= 3, `guard peak ${f.peak()}`);
    let merging = 0;
    for (const e of f.events()) { if (e.startsWith('merge-start')) assert(++merging === 1, 'merges overlapped'); if (e.startsWith('merge-end')) assert(--merging === 0, 'merge event mismatch'); }
    assert(merging === 0, 'merge did not finish');
    const zero = fixture(join(ctx.universeRoot, `${ctx.engine}-zero`), 0);
    const r = await zero.run();
    assert(r.landed.length === 10 && zero.prepared.length === 0 && JSON.stringify(zero.singles) === JSON.stringify(zero.cars.map(c => c.pr)), `zero: ${JSON.stringify(r)}`);
    const mixed = fixture(join(ctx.universeRoot, `${ctx.engine}-mixed`), 3, 'normal', { 2: 'src/auth/token.ts', 3: 'plain-1.txt' });
    const protectedCar = { ...mixed.cars[3]!, reviewRequired: true };
    const mr = await mixed.run([mixed.cars[0]!, mixed.cars[1]!, mixed.cars[2]!, protectedCar]);
    assert(!mixed.prepared.includes(2) && !mixed.prepared.includes(4), `protected cars prepared beside others: ${JSON.stringify(mr)}`);
    const timeline = mixed.events();
    assert(timeline.includes('guard-start 3') && timeline.indexOf('guard-start 3') > timeline.indexOf('merge-end 1'), `shared file prepared beside another car: ${timeline}`);
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
