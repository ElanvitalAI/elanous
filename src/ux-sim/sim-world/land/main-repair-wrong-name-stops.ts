import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { BODY, LINE, world } from './main-repair-named-fixture.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'MAIN-REPAIR-WRONG-NAME-STOPS', title: 'Incorrect or unreadable named changes and deleted tests stay refused',
  async run(ctx) {
    const w = world(join(ctx.universeRoot, 'wrong'));
    const cases = [
      ['wrong number', BODY.replace('#42', '#44'), 'not found'],
      ['unrelated merged PR', BODY.replace('#42', '#43'), 'not added'],
      ['diff header is not an added line', 'Behaviour changed by: #43 — literal.txt — ++ b/literal.txt', 'not added'],
      ['wrong file', BODY.replace('product.ts', 'other.ts'), 'not added'],
      ['wrong line', BODY.replace(LINE, 'export const number = 9;'), 'not added'],
      ['test as product', BODY.replace('product.ts', 'product.test.ts'), 'not a product file'],
      ['missing line', '', 'required'],
    ];
    for (const [name, body, answer] of cases) { const got = w.refuse(body); if (got?.kind !== 'test-changed' || !got.why.includes(answer!)) return { ok: false, reason: name!, diff: JSON.stringify(got) }; }
    const unread = w.refuse(BODY, w.files, [w.job], () => ({ status: 1, stdout: '', stderr: 'unreadable' }));
    if (unread?.kind !== 'test-changed' || !unread.why.includes('history is unreadable')) return { ok: false, reason: 'unreadable git', diff: JSON.stringify(unread) };
    const scene = w.refuse(BODY, [...w.files, 'src/ux-sim/sim-world/land/a.ts']);
    if (scene?.kind !== 'test-changed' || !scene.why.includes('src/ux-sim/sim-world/land/a.ts')) return { ok: false, reason: 'changed scene', diff: JSON.stringify(scene) };
    const deleted = world(join(ctx.universeRoot, 'deleted'), 'deleted').refuse();
    if (deleted?.kind !== 'test-changed' || !deleted.why.includes('deletes a test')) return { ok: false, reason: 'deleted test', diff: JSON.stringify(deleted) };
    const stale = world(join(ctx.universeRoot, 'stale'), 'stale').refuse();
    if (stale?.kind !== 'test-changed' || !stale.why.includes('no longer on main')) return { ok: false, reason: 'stale line', diff: JSON.stringify(stale) };
    return { ok: true };
  } }];
