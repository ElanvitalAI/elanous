// The two notice doors run real capsules; HQ pulls their checkpoint and seeds a second real capsule.
// Only the cloud notice and the second body's model are synthetic.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { capsuleCheckpointScene } from '../fleet/subagent-capsule-checkpoint.js';
import { afterConfirmedLoss, confirmedLossPassed, runNext } from '../fleet/capsule-confirmed-loss.js';
import { ownBrain } from '../fleet/GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { checkpointPass, emptyCheckpointState, liveFetchCheckpoints, liveSeedResume, resumeFor, resumeGoalText } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function continueOnNext(root: string, kind: 'reclaimed' | 'aws-address') {
  const cut = await capsuleCheckpointScene(root, kind);
  if (!cut.ok || !('repo' in cut) || !cut.repo) return { phase: 'cut', cut };
  const repo = cut.repo, next = join(root, 'host-c'), storeDir = join(root, 'hq-store');
  git(root, ['clone', '-q', repo, next]);
  const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const state = emptyCheckpointState();
  const pulled = checkpointPass({ state, policy: policy.hq, now: new Date('2026-12-24T00:00:00Z'),
    ledger: { batches: { b: { host: 'host-a', state: 'placed', executionPath: 'subagent', goals: ['member'] } }, goals: { member: { status: 'placed', host: 'host-a', batch: 'b' } } },
    ports: { goingAway: () => true, fetchCheckpoints: host => liveFetchCheckpoints(host, { policy, storeAbs: storeDir, objectsFromAbs: repo, remoteRepo: '~/repo', url: () => repo }) } });
  const row = resumeFor(state, { id: 'member', cls: 'infra' }, 'host-c');
  if (!row) return { phase: 'pull', pulled };
  const seeded = liveSeedResume('host-c', row, { policy, storeAbs: storeDir, remoteRepo: '~/repo', url: () => next });
  if (!seeded.ok) return { phase: 'seed', seeded };
  const goal = resumeGoalText(policy.hq, row, 'Make the part.');
  const outcome = await runNext(root, next, goal);
  return { phase: 'continued', cut: cut.ok, pulled: pulled.pulled, reason: row.reason?.split(' action=')[0], seeded: seeded.ok, ...outcome };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-CHECKPOINT', title: 'Both reclaimed capsules continue on another server',
  async run(ctx) {
    return ownBrain(async () => {
      const failures: string[] = [];
      for (const kind of ['reclaimed', 'aws-address'] as const) {
        const result = await continueOnNext(join(ctx.universeRoot, kind), kind);
        ctx.recorder.event('reclaimed-continuation', { kind, result });
        if (result.phase !== 'continued' || result.cut !== true || JSON.stringify(result.pulled) !== '["host-a"]' || result.reason !== 'interruption-notice stopped' || result.seeded !== true || result.before !== 'base\nhalf done\n' || result.after !== 'base\nhalf done\nfinished\n' || result.commands !== 1 || result.state !== 'done')
          failures.push(`${kind}: ${JSON.stringify(result)}`);
      }
      for (const kind of ['reclaimed', 'aws-address'] as const) {
        const result = await afterConfirmedLoss(join(ctx.universeRoot, `confirmed-${kind}`), kind);
        ctx.recorder.event('reclaimed-confirmed-loss', { kind, result });
        if (!confirmedLossPassed(result))
          failures.push(`confirmed-${kind}: ${JSON.stringify(result)}`);
      }
      const liveTool = await capsuleCheckpointScene(join(ctx.universeRoot, 'live-tool'), 'tool-lives');
      ctx.recorder.event('reclaimed-live-tool', liveTool);
      if (!liveTool.ok || !('said' in liveTool) || liveTool.said !== 'ended unfinished: workspace quiescence unconfirmed; wait for host loss')
        failures.push(`live-tool: ${JSON.stringify(liveTool)}`);
      return failures.length ? simWorldFailure('a reclaimed capsule did not continue', failures.join(' | ')) : { ok: true as const };
    });
  },
}];
