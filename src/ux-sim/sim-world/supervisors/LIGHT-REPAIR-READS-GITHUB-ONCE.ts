// LIGHT-REPAIR-READS-GITHUB-ONCE — the fleet repair reader shares one main/branch snapshot for a placing round.
// Real: repairFactsReader and liveRepairFacts. Synthetic: the Git remotes and four waiting pull requests.
import { join } from 'node:path';
import { repairFactsReader } from '../../../kit/fleet-conductor/light-repair.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';

const EXPECTED = {
  mainReads: 1,
  branchListings: 1,
  totalRemoteCalls: 2,
  disabledMutationFails: true,
  answersSame: true,
  conflicts: [false, false, true, false],
  movedHead: null,
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIGHT-REPAIR-READS-GITHUB-ONCE',
  title: 'Four waiting repairs share one GitHub read, preserve answers, and see a moved head',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'test-state'));
    try {
      const round = await world(join(ctx.universeRoot, 'round'), {
        1: { branch: 'fleet/a' },
        2: { branch: 'fleet/b', file: 'src/auth/session.py' },
        3: { branch: 'fleet/c', file: 'src/shared.py', conflict: true },
        4: { branch: 'fleet/d' },
      });
      // The old path is the disabling mutation: it asks GitHub once per repair.
      const disabled = round.asks(false);
      const shared = round.asks(true);

      const movedWorld = await world(join(ctx.universeRoot, 'moved'), { 7: { branch: 'fleet/moved' } });
      const oldHead = movedWorld.tip('fleet/moved');
      movedWorld.push('fleet/moved', 'src/part.py', 'moved head\n');
      const movedReader = repairFactsReader(movedWorld.policy, movedWorld.at('hq'));
      const movedHead = movedReader({ pr: 7, branch: 'fleet/moved', head: oldHead });

      const got = {
        // Trace the real Git commands during the four reads; the upload-pack count remains an independent total.
        mainReads: shared.commands.filter(args => args.slice(args.indexOf('ls-remote')).join(' ') === `ls-remote ${round.policy.ship.remote} refs/heads/${round.policy.ship.base}`).length,
        branchListings: shared.commands.filter(args => args.slice(args.indexOf('ls-remote')).join(' ') === `ls-remote --heads ${round.policy.ship.remote}`).length,
        totalRemoteCalls: shared.asked,
        disabledMutationFails: disabled.asked !== 2,
        answersSame: JSON.stringify(disabled.facts) === JSON.stringify(shared.facts),
        conflicts: shared.facts.map(fact => fact?.conflict ?? false),
        movedHead,
      };
      ctx.recorder.event('light-repair-github-once', got);
      return JSON.stringify(got) === JSON.stringify(EXPECTED)
        ? { ok: true as const }
        : simWorldFailure('light repair did not share the GitHub snapshot or reject the moved head', JSON.stringify({ got, expected: EXPECTED }));
    } finally {
      setTestStateRoot(previous ?? null);
    }
  },
}];
