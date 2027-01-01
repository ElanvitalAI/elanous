// SAME-CAUSE-THREE-TIMES — 12-29: 41 pull requests were red three or more times in a row for the same failing names, and each new body made the same
// change again. Real: the round, the receipts, HQ's reader, the policy. Synthetic: the pull request, its heads and the servers.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { repairWorld, type Round } from './repair-hears-the-newest-red.js';
import type { SimWorldScenario } from '../types.js';

const head = (i: number): string => `${i}a`.repeat(20);
/** Heads 1, 2, … with what failed on each · undefined = the gate's own server failed. */
const reds = (...tests: (string | undefined)[]) => tests.map((test, i) => ({ head: head(i + 1), ...(test ? { test } : {}) }));
const same = (n: number) => reds(...Array.from({ length: n }, () => 'same'));
/** The end of what was sent, or of the events when nothing was. */
const seen = (x: Round): string => (x.goal ?? x.events).slice(-1200);
const causeFirst = (x: Round): void => assert.ok(x.goal?.includes('First find the cause'), `expected the body to look for the cause, observed: ${seen(x)}`);
const smallerCut = (x: Round): void => assert.ok(x.goal?.includes('Take one failing name only'), `expected a smaller cut, observed: ${seen(x)}`);
const toPerson = (x: Round, times: number): void => {
  assert.equal(x.goal, null, 'expected no further body'); assert.equal(x.row.status, 'card');
  assert.match(x.row.why, new RegExp(`same cause on ${times} heads in a row, also after 2 other ways \\(cause-first from \\w+, smaller-cut from \\w+\\)[\\s\\S]*What was tried[\\s\\S]*the same as before`, 'u'));
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAME-CAUSE-THREE-TIMES', title: 'A repair that met the same cause three times goes another way, and after two other ways to a person',
  async run({ universeRoot, recorder }) {
    const at = (name: string) => repairWorld(join(universeRoot, name));
    const once = async (name: string, ...tests: (string | undefined)[]) => (await at(name))(head(tests.length), reds(...tests));
    const three = await once('three', 'same', 'same', 'same');
    causeFirst(three);
    assert.ok(three.goal?.includes(`${head(3).slice(0, 12)}: 1 failing, the same as before (same)`), `expected the tries, newest first, observed: ${seen(three)}`);
    // Five equal reds from before this rule: no body was given another way yet, so both ways come first, each to a body, and only then the person.
    const five = await at('five');
    causeFirst(await five(head(5), same(5)));
    smallerCut(await five(head(6), same(6), { ended: 'pushed' }));
    toPerson(await five(head(7), same(7), { ended: 'pushed' }), 7);
    // A start that was refused gave nobody the way; a body that found nothing to change had it.
    const refused = await at('refused');
    const no = await refused(head(3), same(3), { refuse: true });
    assert.equal(no.goal, null); assert.equal(no.row.sameCause, undefined, 'expected a refused start to count no way');
    causeFirst(await refused(head(3), same(3)));
    smallerCut(await refused(head(3), same(3), { ended: 'no-change' }));
    // A cause that moves, and a red that only says that a server failed, are not the same cause: the goal goes on as it did.
    const moved = await once('moved', 'one', 'two', 'three'), faults = await once('faults', 'same', undefined, 'same');
    for (const x of [moved, faults]) assert.ok(x.goal && !/First find the cause|Take one failing name/u.test(x.goal), `expected an ordinary repair, observed: ${seen(x)}`);
    assert.ok(moved.goal?.includes('Earlier tries at this pull request'), 'expected every repair to read its earlier tries');
    recorder.event('same-cause', { three: 'cause-first', five: ['cause-first', 'smaller-cut', 'card'], refused: ['no way', 'cause-first', 'smaller-cut'] });
    return { ok: true };
  },
}];
