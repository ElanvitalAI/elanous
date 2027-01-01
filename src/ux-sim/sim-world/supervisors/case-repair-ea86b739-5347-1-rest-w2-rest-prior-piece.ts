// CASE-REPAIR-EA86B739-5347-1-REST-W2-REST-PRIOR-PIECE — Prior piece of CASE-REPAIR-EA86B739-5347-1-REST-W2 preserves delivered behavior
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { ruleRewritten } from '../../../kit/fleet-conductor/light-repair.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { simWorldScenarios as priorW2 } from './case-repair-ea86b739-5347-1-rest-w2.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

function placeSynthetic(ctx: SimWorldScenarioContext, name: string, branch: string) {
  const w = world(ctx, name, { goals: 0, mission: true, cap: 5 });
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
  writeFileSync(git, `#!/bin/sh\nfor arg in "$@"; do if [ "$arg" = push ]; then echo push >> ${JSON.stringify(pushes)}; exit 0; fi; done\nexec ${JSON.stringify(realGit.stdout.trim())} "$@"\n`, { mode: 0o755 });
  let seeds = 0;
  const d = {
    ...w.d,
    codeSubagentRoom: () => 1,
    ports: {
      ...w.d.ports,
      prView: () => ({ state: 'OPEN', isDraft: false, isCrossRepository: false, head: 'a'.repeat(40), branch, title: 'repair', labels: [] }),
      hqLaneText: () => '',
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
    events,
    launches: w.missions.length + w.capsules.length,
    seeds,
    pushes: readFileSync(pushes, 'utf8'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-EA86B739-5347-1-REST-W2-REST-PRIOR-PIECE',
    title: 'Prior piece of CASE-REPAIR-EA86B739-5347-1-REST-W2 preserves delivered behavior',
    async run(ctx) {
      // E1: the already-delivered W2 scenario remains green.
      const w2 = priorW2.find(s => s.id === 'CASE-REPAIR-EA86B739-5347-1-REST-W2');
      if (!w2) return simWorldFailure('E1: prior W2 scenario missing');
      const w2Result = await w2.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'prior-w2') });
      if (!w2Result.ok) return simWorldFailure('E1: prior W2 delivered behavior regressed', w2Result.diff);

      // C1: landing rule rewrite refusal & unread diff fail-closed.
      const policy = 'graphs/policies/land-review-hold.yaml';
      const rewritten = ruleRewritten(
        args => (args[0] === 'merge-base' ? { status: 0, stdout: 'base\n' } : { status: 0, stdout: args[5] === 'old-head' ? '' : `${policy}\0` }),
        'main',
        'old-head',
        'new-head',
      );
      if (rewritten !== 'the repair touched: a rule of landing that this pull request was not about: graphs/policies/land-review-hold.yaml') {
        return simWorldFailure('C1: landing rule rewrite refusal changed', String(rewritten));
      }
      const diffFailed = ruleRewritten(() => ({ status: 1, stdout: '', stderr: 'synthetic read failure' }), 'main', 'old-head', 'new-head');
      if (diffFailed !== 'repair rule: diff could not be read (diff synthetic read failure)') {
        return simWorldFailure('C1: unread rule diff must fail closed', String(diffFailed));
      }

      // U1: synthetic input for PRIOR-PIECE at the real nodePlace entry point.
      const held = placeSynthetic(ctx, 'u1-release', 'release/0.4.34');
      if (
        held.status !== 'carded' ||
        held.why !== 'FLEET-NO-PUSH-FOREIGN-PR: release branch is protected from repair' ||
        !held.events.includes('Keep the release branch protected; use an eligible branch for repair') ||
        held.launches !== 0 ||
        held.seeds !== 0 ||
        held.pushes !== ''
      ) {
        return simWorldFailure('U1: synthetic release branch input was not held at nodePlace', JSON.stringify(held));
      }

      const normal = placeSynthetic(ctx, 'u1-fleet', 'fleet/land-repair-prior-piece-control');
      if (normal.launches !== 1 || normal.status !== 'placed') {
        return simWorldFailure('E1: ordinary fleet repair control did not place', JSON.stringify(normal));
      }

      ctx.recorder.event('prior-piece', { heldStatus: held.status, normalStatus: normal.status, rewritten });
      return { ok: true };
    },
  },
];
