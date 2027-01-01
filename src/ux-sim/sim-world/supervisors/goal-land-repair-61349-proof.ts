import { simWorldScenarios as retry } from './rail-retry-while-it-installs.js';
import { simWorldScenarios as security } from './rail-security-card-no-default.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { world } from './rail-cuts-at-green.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function revertedSecurity(root: string): string | null {
  const w = world(root, 'green'), repo = join(root, 'repo.git');
  const git = (...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
    if (r.status !== 0 || r.errorCode) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git('rm', 'src/auth/access.ts');
  git('commit', '-qm', 'revert security change');
  const end = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', end);
  recordGreen(root, end, new Date('2026-12-19T00:00:00Z'), undefined);
  w.tick(61);
  const cards = w.card().list({ status: 'open' });
  if (cards.length !== 1 || !cards[0]!.pendingQuestion?.includes('src/auth/access.ts') ||
      !cards[0]!.pendingQuestion?.includes('No net changed lines')) return 'reverted security change did not raise the review card';
  if (w.sent() !== 1) return 'the green safe prefix was not dispatched';
  const event = readFileSync(triggerEventLedgerPath(root), 'utf8');
  if (!event.includes(w.middle.slice(0, 12)) || event.includes(end.slice(0, 12))) return 'the dispatch did not stop at the safe prefix';
  w.tick(77);
  if (w.sent() !== 1 || w.card().list({ status: 'open' }).length !== 1) return 'the unanswered security question did not remain open without duplicate dispatch';
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61349-PROOF',
  title: 'Security approval and urgent installation coexist without duplicate requests',
  async run(ctx) {
    const first = await retry[0]!.run(ctx);
    if (!first.ok) return first;
    const second = await security[0]!.run(ctx);
    if (!second.ok) return second;
    const failure = revertedSecurity(join(ctx.universeRoot, 'reverted-security'));
    return failure ? simWorldFailure(failure) : { ok: true };
  },
}];
