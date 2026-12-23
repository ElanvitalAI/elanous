// UNION-GOES-ON-FROM-THE-COMMIT — the next body of a union slice starts from the commit the one before it left, and the union ends in one PR.
// Fake device and real code are those of union-harvests-at-hq.ts: real git repositories for the servers, HQ and the remote.
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { union } from './union-harvests-at-hq.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-GOES-ON-FROM-THE-COMMIT',
  title: 'The next body of a union slice starts from the commit the dead one left, and what the dead one writes later is not taken',
  async run({ universeRoot: root }) {
    const every = ['slice one', 'slice three', 'slice two'], say = (r: unknown) => JSON.stringify(r);
    const died = await union(join(root, 'died'), undefined, undefined, { slice: 'two' });
    if (!died.ok || died.prs !== 1 || say(died.slices) !== say(every) || say(died.starts.two) !== say([null, 'slice two']) || say(died.rest) !== say(['rest two']))
      return simWorldFailure('the next body did not go on from the commit of the dead one to one PR', say(died));
    if (died.late) return simWorldFailure('what the dead body wrote after it was replaced came into the union', say(died));
    // The next body hands in the branch of the dead one: that is not the branch it was given.
    const posed = await union(join(root, 'posed'), undefined, undefined, { slice: 'two', poses: true });
    if (posed.ok || posed.prs || posed.late || !/CODE branch/.test(posed.why ?? '')) return simWorldFailure('a result of the dead body was taken as the slice', say(posed));
    // A dead body never came to the check of its result: a commit with a security file stays on its server, and the slice is made from the start.
    const guarded = await union(join(root, 'guarded'), undefined, undefined, { slice: 'two', writes: 'src/auth/token.ts' });
    if (!guarded.ok || say(guarded.starts.two) !== say([null, null]) || guarded.sent.filter(l => l === 'slice two').length !== 1) return simWorldFailure('an unchecked security change left the server', say(guarded));
    // A slice an earlier union finished is gone on from, although main has moved since.
    const again = await union(join(root, 'again'), undefined, undefined, undefined, 'two');
    return again.ok && again.prs === 1 && say(again.starts.two) === say(['slice two']) && say(again.slices) === say(every)
      ? { ok: true } : simWorldFailure('the commit of an earlier union was not used', say(again));
  },
}];
