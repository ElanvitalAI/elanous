import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { liveOrganFacts } from '../../../kit/elan-organ/sources.js';
import { retireScenes } from '../ops/spot-retire-keeps-work.js';
import { requirePendingSource, simWorldScenarios as organScenes } from './m5-tc-ux-organ-units-done.js';
import type { SimWorldScenario } from '../types.js';

// These source checks pin the three reported repairs; they are not a substitute
// for the compiler's semantic check, which is run separately by the pregate.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-90055CC2A2F0-PROOF',
  title: 'Main type repairs preserve spot and organ behavior',
  async run(ctx) {
    const spot = readFileSync(new URL('../ops/spot-retire-keeps-work.ts', import.meta.url), 'utf8');
    const organ = readFileSync(new URL('./m5-tc-ux-organ-units-done.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(spot, /\.toSorted\s*\(/, 'spot must not use unsupported toSorted');
    assert.match(organ, /const rows\s*:\s*\{[^}]+\}\[\]\s*=\s*\[\]/, 'organ rows must have an explicit element type');
    assert.match(organ, /if \(source\.pending === null\)/, 'unreadable pending must be reported as unavailable');
    assert.match(organ, /pending:\s*required\.pending\.length/, 'pending length must be read only after the null guard');
    const unreadRoot = join(ctx.universeRoot, 'unread-fixture');
    mkdirSync(join(unreadRoot, 'release'), { recursive: true });
    const badDb = new Database(join(unreadRoot, 'release', 'features.sqlite'));
    badDb.exec('CREATE TABLE unrelated (id TEXT)');
    badDb.close();
    const tc = loadOrgans().find(o => o.spec?.id === 'tc')?.spec;
    assert.ok(tc, 'TC organ must load');
    const unavailable = await liveOrganFacts(tc, unreadRoot, new Date('2026-12-21T12:00:00.000Z'));
    assert.equal(unavailable.pending, null, 'broken ledger must be unavailable, not empty');
    const failure = requirePendingSource(unavailable, tc.id);
    assert.equal(failure.ok, false, 'unavailable pending must fail the real guard');
    if (failure.ok) throw new Error('unavailable pending was accepted');
    assert.equal(failure.reason, 'U1 tc: pending source unavailable');
    assert.match(failure.diff, /seat-cells:TC:/, 'failure must preserve the source diagnostic');
    const kept = retireScenes['a branch nobody has open, a stash and a commit from another machine are work; what HQ or GitHub holds is not'];
    const unread = retireScenes['no answer is not «clean»: an hour later it is asked again, then a person gets the list, and only a yes lets it go'];
    const other = retireScenes['one machine whose work cannot be taken does not hold another one'];
    assert.ok(typeof kept === 'function' && typeof unread === 'function' && typeof other === 'function', 'spot scenarios must exist');
    await kept();
    await unread();
    await other();
    const organScene = organScenes.find(s => s.id === 'GOAL-M5-TC-UX-ORGAN-UNITS-DONE-PROOF');
    assert.ok(organScene, 'organ scenario must exist');
    const result = await organScene.run(ctx);
    assert.equal(result.ok, true, 'organ real path must retain and report its units');
    ctx.recorder.event('main-types.proof', { spot: 'kept, unread, other', organ: 'units-done' });
    return { ok: true };
  },
}];
