import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { join } from 'node:path';
import { nodePlace, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { LANDING_RULE, LANDING_RULE_PATHS, ruleRewritten } from '../../../kit/fleet-conductor/light-repair.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

function place(ctx: SimWorldScenarioContext, branch: string, labels: string[] = [], lane: string | null = '') {
  const w = world(ctx, branch.replaceAll('/', '-'), { goals: 0, mission: true, cap: 5 });
  const id = 'LAND-REPAIR-45880';
  const goal: GoalRow = { id, title: 'Repair PR #45880', version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: w.d.now.toISOString(), triedHosts: [], goal: 'Repair the red check of PR #45880', missionAgent: 'claude' };
  writeFileSync(join(w.d.dir, 'events.jsonl'), '');
  writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {} }));
  writeFileSync(join(w.d.dir, 'execution.json'), JSON.stringify({ run: w.d.runId, paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
  // A fake git executable records push attempts before any network operation.
  // Other git calls still use the real executable; each case has its own log.
  const bin = join(w.d.dir, 'bin'), pushes = join(w.d.dir, 'pushes');
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' });
  if (realGit.status !== 0 || !realGit.stdout.trim()) throw new Error('git executable unreadable');
  mkdirSync(bin); writeFileSync(pushes, '');
  const git = join(bin, 'git');
  writeFileSync(git, `#!/bin/sh\nfor arg in "$@"; do if [ "$arg" = push ]; then echo push >> ${JSON.stringify(pushes)}; exit 0; fi; done\nexec ${JSON.stringify(realGit.stdout.trim())} "$@"\n`, { mode: 0o755 });
  const probe = spawnSync(git, ['push'], { encoding: 'utf8' });
  if (probe.status !== 0 || readFileSync(pushes, 'utf8') !== 'push\n') throw new Error('push observer failed its positive control');
  writeFileSync(pushes, '');
  let seeds = 0;
  const d = { ...w.d, codeSubagentRoom: () => 1, ports: { ...w.d.ports,
    prView: () => ({ state: 'OPEN', isDraft: false, isCrossRepository: false, head: 'a'.repeat(40), branch, title: 'repair', labels }),
    hqLaneText: () => lane, repairFacts: () => ({ files: ['src/example.ts'], conflict: false }),
    seedRepair: () => { seeds++; const sent = spawnSync(git, ['push'], { encoding: 'utf8' }); if (sent.status !== 0) throw new Error('fake seed push failed'); return { ok: true as const, base: 'a'.repeat(40) }; },
    missionBrain: () => ({ door: 'native' as const, agent: 'claude' as const, route: null, payer: null, model: null, account: null, pace: null, why: 'sim' }),
  } };
  const path = process.env.PATH;
  try { process.env.PATH = `${bin}:${path ?? ''}`; nodePlace(d); }
  finally { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; }
  const ledger = readLedger(d);
  const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8');
  return { status: ledger.goals[id]?.status, why: ledger.goals[id]?.why, events, launches: w.missions.length + w.capsules.length, seeds, pushes: readFileSync(pushes, 'utf8') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-EA86B739-5347-1-REST-W2', title: 'Release branch repair stays held',
  async run(ctx) {
    const errors: string[] = [];
    for (const [labels, lane] of [[[], ''], [['delegates:fleet'], ''], [[], null]] as Array<[string[], string | null]>) {
      const result = place(ctx, 'release/0.4.31', labels, lane);
      if (result.status !== 'carded' || result.why !== 'FLEET-NO-PUSH-FOREIGN-PR: release branch is protected from repair') errors.push('C1: missing distinct release branch hold reason');
      if (!result.events.includes('Keep the release branch protected; use an eligible branch for repair')) errors.push('C1: missing release-specific hold guidance');
      if (/GitHub login/i.test(result.events)) errors.push(`C1: misleading GitHub login advice: ${result.events}`);
      if (result.pushes !== '') errors.push(`C1/U1: git push attempted: ${result.pushes}`);
      if (result.launches !== 0 || result.seeds !== 0 || result.status === 'placed') errors.push(`C1: placement or push path started: ${JSON.stringify(result)}`);
    }
    // The release prefix is case-insensitive even when the lane cannot be read.
    const mixedCase = place(ctx, 'ReLeAsE/0.4.31', ['delegates:fleet'], null);
    if (mixedCase.status !== 'carded' || mixedCase.why !== 'FLEET-NO-PUSH-FOREIGN-PR: release branch is protected from repair') errors.push('E1: mixed-case release branch must remain protected when lane is unreadable');
    if (mixedCase.launches !== 0 || mixedCase.seeds !== 0 || mixedCase.pushes !== '') errors.push('E1: mixed-case release branch must not launch or push');
    if (!mixedCase.events.includes('Keep the release branch protected; use an eligible branch for repair')) errors.push('E1: mixed-case release branch must retain release guidance');
    if (!LANDING_RULE_PATHS.includes('graphs/policies/land-review-hold.yaml') || !LANDING_RULE.test('graphs/policies/land-review-hold.yaml')) errors.push('E1: landing hold rule must remain protected');
    if (LANDING_RULE_PATHS.some(path => !LANDING_RULE.test(path) || (path.endsWith('.yaml') && !existsSync(join(runtimeRoot(), path))))) errors.push('E1: all protected landing rules must match existing files');
    // Exercise the actual rule-diff decision, not just the path matcher. The fake
    // git boundary describes a new policy change and a failed diff separately.
    const policy = 'graphs/policies/land-review-hold.yaml';
    const diff = (args: string[]) => args[0] === 'merge-base'
      ? { status: 0, stdout: 'base\n' }
      : { status: 0, stdout: args[5] === 'old-head' ? '' : `${policy}\0` };
    const rewritten = ruleRewritten(diff, 'main', 'old-head', 'new-head');
    if (rewritten !== 'the repair touched: a rule of landing that this pull request was not about: graphs/policies/land-review-hold.yaml') errors.push(`E1: new review-hold policy change must be refused: ${rewritten}`);
    const diffFailed = ruleRewritten(() => ({ status: 1, stdout: '', stderr: 'synthetic read failure' }), 'main', 'old-head', 'new-head');
    if (diffFailed !== 'repair rule: diff could not be read (diff synthetic read failure)') errors.push(`E1: unread rule diff must fail closed: ${diffFailed}`);
    const unread = place(ctx, 'fleet/land-repair-land-repair-45880', [], null);
    if (!unread.events.includes('foreign-pr-lane-unread') || unread.launches !== 0 || unread.seeds !== 0 || unread.status === 'placed') errors.push('E1: unread lane must still fail closed');
    const normal = place(ctx, 'fleet/land-repair-land-repair-45880');
    if (normal.launches !== 1 || normal.status !== 'placed') errors.push(`E1: fleet repair did not start: ${JSON.stringify(normal)}`);
    ctx.recorder.event('release-repair', { errors });
    return errors.length ? { ok: false, diff: errors.join('\n') } : { ok: true };
  },
}];
