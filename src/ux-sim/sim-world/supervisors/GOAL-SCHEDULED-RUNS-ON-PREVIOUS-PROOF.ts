// SCHEDULED-RUNS-ON-PREVIOUS — the real rail-watch tick, choice file and live launcher over two installed builds. Replays 12-22 14:05:
// the new build was green, but its scheduled runs found no gh, aws or gcloud. The smoke results and builds are synthetic.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadRailWatchRollbackPolicy, previousTakesRuns } from '../../../cli/land-rail-watch-cli.js';
import { tickRailWatch, type RailWatchDeps } from '../../../land-graph/rail-watch.js';
import { scheduledGraphPath, scheduledRunsRoot, SCHEDULED_RUNS_SWITCH } from '../../../loops/scheduled-runs-root.js';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import type { LaunchRow } from '../../../loops/trigger-launch.js';
import { triggerRegistryPolicyPath } from '../../../loops/trigger-registry.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';

type Edge = 'moved' | 'switch-off' | 'previous-gone' | 'fixed-build' | 'unreadable-ledger';
const sha = (c: string) => c.repeat(40);

export async function scheduledRunsScene(universe: string, edge: Edge) {
  const root = join(universe, edge); mkdirSync(root, { recursive: true });
  const prefix = join(realpathSync(root), 'install'), stateRoot = join(realpathSync(root), 'state');
  const pkg = (c: string) => join(prefix, 'versions', c, 'node_modules', 'elanous');
  const install = (c: string) => {
    for (const f of ['bin/elanous.mjs', 'graphs/triggers/daily.yaml']) { mkdirSync(dirname(join(pkg(c), f)), { recursive: true }); writeFileSync(join(pkg(c), f), ''); }
    writeFileSync(join(pkg(c), 'bin/elanous.mjs'), `require('node:fs').writeFileSync(${JSON.stringify(join(realpathSync(root), 'ran'))}, '${c} ' + process.argv.slice(2, 5).join(' '));\n`);
    mkdirSync(dirname(triggerRegistryPolicyPath(pkg(c))), { recursive: true }); copyFileSync(triggerRegistryPolicyPath(), triggerRegistryPolicyPath(pkg(c)));
    writeFileSync(join(prefix, 'versions', c, 'install.json'), JSON.stringify({ commit: sha(c), installedAt: '2026-12-22T05:05:00Z' }));
    symlinkSync(join(prefix, 'versions', c), join(prefix, 'next')); renameSync(join(prefix, 'next'), join(prefix, 'current'));
  };
  let now = 'a', tools = true, recoverOnConfirm = false, reads = 0; const cards: string[] = [];
  const watch = (on = edge !== 'switch-off') => tickRailWatch({ stateRoot, now: () => new Date('2026-12-22T05:20:00Z'), installedSha: () => sha(now), recipients: ['TC'],
    landedBetween: () => [], post: (_to, body) => { cards.push(body); }, runSmokes: () => { const found = tools || (recoverOnConfirm && ++reads > 1); return [{ id: 'version', ok: true, detail: 'exit 0' }, { id: 'scheduled-tools', ok: found, ...(!found ? { failure: 'missing-tools' as const } : {}), detail: found ? 'found' : 'no gh, aws, gcloud' }]; },
    rollbackPolicy: { ...loadRailWatchRollbackPolicy()!, auto: false }, rollback: () => ({ ok: false, reason: 'scene' }),
    scheduledRuns: { on, take: s => previousTakesRuns(prefix, s, bin => [{ id: 'loop-trigger-list', ok: edge !== 'unreadable-ledger' && existsSync(bin), detail: 'exit 1 · no such column: memo_liveness' }]) } } satisfies RailWatchDeps);
  if (edge !== 'switch-off') assert.equal((await setOpsValue({ key: SCHEDULED_RUNS_SWITCH, value: 1, by: 'GUARDIAN', why: 'scene' }, { stateRoot })).ok, true);
  const start = () => { const l = liveLauncher(pkg('a'), stateRoot); return [l.root, l.graphPath?.('graphs/triggers/daily.yaml') ?? null]; };

  install('a'); watch();
  install('b'); now = 'b'; tools = false;
  recoverOnConfirm = true; reads = 0;
  assert.equal(watch().status, 'flake');
  assert.equal(existsSync(join(stateRoot, 'land-graph', 'scheduled-runs.json')), false);
  recoverOnConfirm = false;
  if (edge === 'previous-gone') rmSync(join(prefix, 'versions', 'a'), { recursive: true });
  assert.equal(watch().status, 'regressed');
  const onA = [pkg('b'), join(pkg('a'), 'graphs/triggers/daily.yaml')], onB = [pkg('b'), null];
  assert.deepEqual(start(), edge === 'moved' || edge === 'fixed-build' ? onA : onB);
  assert.match(cards[0]!, edge === 'switch-off' ? /stay on this build\. To start them from the previous build a{12}: eln ops-value set/
    : edge === 'previous-gone' ? /cannot take them \(it is no longer installed\)/ : edge === 'unreadable-ledger' ? /cannot take them \(loop-trigger-list: exit 1 · no such column/ : /start from the previous build a{12} until/);
  if (edge === 'moved') {
    // The real detached start: the command that runs is the previous build's own.
    const l = liveLauncher(pkg('a'), stateRoot);
    await l.start({ runId: 'run-1', graphPath: l.graphPath!('graphs/triggers/daily.yaml') } as LaunchRow);
    for (let i = 0; i < 100 && !existsSync(join(root, 'ran')); i++) await Bun.sleep(50);
    assert.equal(readFileSync(join(root, 'ran'), 'utf8'), 'a loop trigger run-launch');
    mkdirSync(join(pkg('b'), 'graphs/triggers'), { recursive: true }); writeFileSync(join(pkg('b'), 'graphs/triggers/new.yaml'), '');
    assert.equal(scheduledGraphPath(pkg('b'), pkg('a'), 'graphs/triggers/new.yaml'), join(pkg('b'), 'graphs/triggers/new.yaml')); // a graph only the new build has
    install('c'); now = 'c';
    assert.equal(scheduledRunsRoot(stateRoot, pkg('c')), pkg('c'));      // a new build is tried first
    assert.equal(watch().status, 'known-break');                          // it is broken too: the last good build is still a, not b
    assert.deepEqual(start(), [pkg('c'), join(pkg('a'), 'graphs/triggers/daily.yaml')]);
  }
  if (edge === 'fixed-build') { install('c'); now = 'c'; tools = true; assert.deepEqual(start(), [pkg('c'), null]); watch(); assert.deepEqual(start(), [pkg('c'), null]); }
  assert.equal(cards.length, 1);
  return { edge, card: cards[0]!.split('\n').find(l => l.includes('Scheduled runs')) };
}

const ID = 'GOAL-SCHEDULED-RUNS-ON-PREVIOUS';
export const simWorldScenarios: readonly SimWorldScenario[] = ([['moved', 'Scheduled runs that lost their tools start from the last good build'], ['switch-off', 'As shipped, the card only says how to switch'],
  ['previous-gone', 'No earlier build is left: the runs stay and the card says so'], ['fixed-build', 'A repaired build takes its runs back by itself'],
  ['unreadable-ledger', 'A previous build that cannot read the ledgers never gets the runs']] as [Edge, string][]).map(([edge, title]) => ({
  id: `${ID}-${edge === 'moved' ? 'PROOF' : edge.toUpperCase()}`, title,
  async run(ctx) { ctx.recorder.event('scheduled-runs', await scheduledRunsScene(ctx.universeRoot, edge)); return { ok: true }; },
}));
