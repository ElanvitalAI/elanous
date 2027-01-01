import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { nodePlace, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { LANDING_RULE, LANDING_RULE_PATHS, lightRepairs } from '../../../kit/fleet-conductor/light-repair.js';
import type { Proposal } from '../../../kit/fleet-conductor/foreign-pr.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

function place(ctx: SimWorldScenarioContext, branch: string, labels: string[] = [], lane: string | null = '') {
  const w = world(ctx, branch.replaceAll('/', '-'), { goals: 0, mission: true, cap: 5 });
  const id = 'LAND-REPAIR-45880';
  const goal: GoalRow = {
    id,
    title: 'Repair PR #45880',
    version: 'sim',
    kind: 'land-repair',
    world: 'land',
    priority: 'P0',
    route: 'goal',
    done: '',
    why: '',
    status: 'verified',
    attempts: 0,
    at: w.d.now.toISOString(),
    triedHosts: [],
    goal: 'Repair the red check of PR #45880',
    missionAgent: 'claude',
  };
  writeFileSync(join(w.d.dir, 'events.jsonl'), '');
  writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {} }));
  writeFileSync(join(w.d.dir, 'execution.json'), JSON.stringify({ run: w.d.runId, paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));

  const bin = join(w.d.dir, 'bin');
  const pushes = join(w.d.dir, 'pushes');
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' });
  if (realGit.status !== 0 || !realGit.stdout.trim()) throw new Error('git executable unreadable');
  mkdirSync(bin);
  writeFileSync(pushes, '');
  const git = join(bin, 'git');
  writeFileSync(
    git,
    `#!/bin/sh\nfor arg in "$@"; do if [ "$arg" = push ]; then echo push >> ${JSON.stringify(pushes)}; exit 0; fi; done\nexec ${JSON.stringify(realGit.stdout.trim())} "$@"\n`,
    { mode: 0o755 },
  );
  const probe = spawnSync(git, ['push'], { encoding: 'utf8' });
  if (probe.status !== 0 || readFileSync(pushes, 'utf8') !== 'push\n') throw new Error('push observer failed its positive control');
  writeFileSync(pushes, '');

  let seeds = 0;
  const d = {
    ...w.d,
    codeSubagentRoom: () => 1,
    ports: {
      ...w.d.ports,
      prView: () => ({ state: 'OPEN', isDraft: false, isCrossRepository: false, head: 'a'.repeat(40), branch, title: 'repair', labels }),
      hqLaneText: () => lane,
      repairFacts: () => ({ files: ['src/example.ts'], conflict: false }),
      seedRepair: () => {
        seeds++;
        const sent = spawnSync(git, ['push'], { encoding: 'utf8' });
        if (sent.status !== 0) throw new Error('fake seed push failed');
        return { ok: true as const, base: 'a'.repeat(40) };
      },
      missionBrain: () => ({ door: 'native' as const, agent: 'claude' as const, route: null, payer: null, model: null, account: null, pace: null, why: 'sim' }),
    },
  };
  const path = process.env.PATH;
  try {
    process.env.PATH = `${bin}:${path ?? ''}`;
    nodePlace(d);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
  const ledger = readLedger(d);
  const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8');
  return {
    status: ledger.goals[id]?.status,
    why: ledger.goals[id]?.why,
    wait: ledger.goals[id]?.wait,
    events,
    launches: w.missions.length + w.capsules.length,
    seeds,
    pushes: readFileSync(pushes, 'utf8'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61097-PROOF',
  title: 'Release branches refuse light repair with distinct hold reason and no login advice, push, or placement',
  async run(ctx) {
    const errors: string[] = [];

    // C1: lightRepairs refuses release branches with a distinct hold reason and no GitHub login claim.
    const w = world(ctx, 'light-release', { goals: 0, mission: true, cap: 5 });
    const lightGoal: GoalRow = {
      id: 'LAND-REPAIR-61097',
      title: 'Repair PR #61097',
      version: 'sim',
      kind: 'land-repair',
      world: 'land',
      priority: 'P0',
      route: 'goal',
      done: '',
      why: '',
      status: 'verified',
      attempts: 0,
      at: w.d.now.toISOString(),
      triedHosts: [],
      goal: 'Repair the red check of PR #61097',
    };
    const notes: Record<string, unknown>[] = [];
    const target = { pr: 61097, branch: 'release/0.4.31', head: 'b'.repeat(40), proposal: 'fleet/proposal-61097' };
    const gate = {
      target: () => target,
      rightOf: () => ({ right: 'proposal' as const, why: 'seat branch', owner: 'seat', branch: target.branch, head: target.head, proposal: target.proposal } satisfies Proposal),
      named: () => ({ title: 'fleet: a part', labels: [] }),
    };
    const lightDeps = {
      ...w.d,
      ports: {
        ...w.d.ports,
        repairFacts: () => ({ files: ['src/example.ts'], conflict: false }),
        seedRepair: () => ({ ok: true as const, base: 'b'.repeat(40) }),
      },
    };
    const fit = lightRepairs(lightDeps, { goals: {}, batches: {}, pregates: {} } as any, [lightGoal], gate, 1, n => notes.push(n));
    if (fit.size !== 0 || lightGoal.notLight !== 'release branch is held from repair') {
      errors.push(`C1: lightRepairs did not refuse release branch distinctly: fit=${fit.size} notLight=${lightGoal.notLight}`);
    }
    if (/GitHub login/i.test(JSON.stringify({ notes, notLight: lightGoal.notLight }))) {
      errors.push(`C1: misleading GitHub login advice in lightRepairs: ${JSON.stringify(notes)}`);
    }

    // C1: nodePlace holds release branch repairs without push, placement, or GitHub login advice.
    for (const [labels, lane] of [[[], ''], [['delegates:fleet'], ''], [[], null]] as Array<[string[], string | null]>) {
      const result = place(ctx, 'release/0.4.31', labels, lane);
      if (result.status !== 'carded' || !result.why?.startsWith('FLEET-NO-PUSH-FOREIGN-PR: release branch is protected')) {
        errors.push(`C1: missing distinct release branch hold reason: ${JSON.stringify({ status: result.status, why: result.why })}`);
      }
      if (result.wait?.code !== 'repair-refused' || result.wait?.why !== 'release branch is held from repair') {
        errors.push(`C1: missing distinct release wait reason: ${JSON.stringify(result.wait)}`);
      }
      if (!result.events.includes('Keep the release branch protected; use an eligible branch for repair')) {
        errors.push('C1: missing release-specific hold guidance');
      }
      if (/GitHub login/i.test(result.events)) {
        errors.push(`C1: misleading GitHub login advice: ${result.events}`);
      }
      if (result.pushes !== '') errors.push(`C1/U1: git push attempted: ${result.pushes}`);
      if (result.launches !== 0 || result.seeds !== 0 || result.status === 'placed') {
        errors.push(`C1: placement or push path started: ${JSON.stringify(result)}`);
      }
    }

    // E1: mixed-case release branch remains protected even when lane is unreadable.
    const mixedCase = place(ctx, 'ReLeAsE/0.4.31', ['delegates:fleet'], null);
    if (mixedCase.status !== 'carded' || !mixedCase.why?.startsWith('FLEET-NO-PUSH-FOREIGN-PR: release branch is protected')) {
      errors.push(`E1: mixed-case release branch must remain protected when lane is unreadable: ${mixedCase.why}`);
    }
    if (mixedCase.launches !== 0 || mixedCase.seeds !== 0 || mixedCase.pushes !== '') {
      errors.push('E1: mixed-case release branch must not launch or push');
    }
    if (!mixedCase.events.includes('Keep the release branch protected; use an eligible branch for repair')) {
      errors.push('E1: mixed-case release branch must retain release guidance');
    }

    // E1: landing rule paths remain protected.
    if (!LANDING_RULE_PATHS.includes('graphs/policies/land-review-hold.yaml') || !LANDING_RULE.test('graphs/policies/land-review-hold.yaml')) {
      errors.push('E1: landing hold rule must remain protected');
    }
    if (LANDING_RULE_PATHS.some(path => !LANDING_RULE.test(path) || (path.endsWith('.yaml') && !existsSync(join(runtimeRoot(), path))))) {
      errors.push('E1: all protected landing rules must match existing files');
    }

    // E1: unreadable lane on non-release branch still fails closed; normal eligible fleet branch launches.
    const unread = place(ctx, 'fleet/land-repair-land-repair-45880', [], null);
    if (!unread.events.includes('foreign-pr-lane-unread') || unread.launches !== 0 || unread.seeds !== 0 || unread.status === 'placed') {
      errors.push('E1: unread lane must still fail closed');
    }
    const normal = place(ctx, 'fleet/land-repair-land-repair-45880');
    if (normal.launches !== 1 || normal.status !== 'placed') {
      errors.push(`E1: fleet repair did not start: ${JSON.stringify(normal)}`);
    }

    ctx.recorder.event('rebuild-pr-61097', { errors });
    return errors.length ? { ok: false, diff: errors.join('\n') } : { ok: true };
  },
}];
