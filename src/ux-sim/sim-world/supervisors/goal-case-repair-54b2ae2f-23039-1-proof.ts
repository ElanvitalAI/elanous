// GOAL-CASE-REPAIR-54B2AE2F-23039-1-PROOF — Proposal verification failure retains body-end and trailing refusal reason
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodeHarvest,
  nodePlace,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OWNER_BRANCH = 'OP/gh-governor-refresh-timeout';
const OWNER_TITLE = '[OP] p0 fix(gh-governor): local-git-latest refresh fits the loaded HQ (LAND-LOCAL-GIT-REFRESH-TIMEOUT)';
const HEAD = '86e469ff43d6e157eef116a3fe39ee4b210b5f16';
const PROPOSAL = 'fleet/proposal-45880-86e469ff43d6';
const REFUSAL_REASON = 'PUSH_HOOK_REFUSAL: pre-receive hook declined protected branch push';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-54B2AE2F-23039-1-PROOF',
    title: 'Proposal verification failure retains body-end and trailing refusal reason',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-12T22:54:28Z');
      const policy = loadFleetConductorPolicy();
      const goal: GoalRow = {
        id: 'LAND-REPAIR-45880',
        title: 'land repair #45880: stale-head',
        version: 'sim',
        kind: 'land-repair',
        world: 'land',
        priority: 'P0',
        route: 'goal',
        done: '',
        why: '',
        status: 'verified',
        attempts: 0,
        at: now.toISOString(),
        triedHosts: [],
        goal: policy.templates['land-repair']!.split('{{id}}').join('LAND-REPAIR-45880'),
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));

      const comments: Array<{ pr: number; body: string }> = [];
      const unexpected = () => { throw new Error('unexpected port'); };
      const mergeReport = `Merged PR #61313 (97a84f5aff41) with origin/main (df0c8a7b4a0) and committed at ead212c5d0e54ca6c94dad34f4d97b1f123e9ca8.\n${'merge-detail: verified file hunk cleanly\n'.repeat(40)}`;
      const childReport = `${mergeReport}${REFUSAL_REASON}\nCHILD_RESULT LAND-REPAIR-45880 pr=none`;

      const ports: ConductorPorts = {
        boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
        readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
        prView: (pr) => pr === 45880
          ? { state: 'OPEN', isDraft: false, head: HEAD, branch: OWNER_BRANCH, title: OWNER_TITLE, labels: [] }
          : null,
        hqLaneText: () => '',
        prComment: (pr, body) => { comments.push({ pr, body }); return true; },
        hosts: () => ['fleet-worker'],
        preemptible: () => false,
        missionAvailable: () => ({ door: 'native', why: 'Codex and GitHub authenticated' }),
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => { throw new Error('a repair must not take the capsule path here'); },
        readMission: () => ({ status: 'done', summary: childReport }),
        launchMission: () => ({ ok: true, id: 'sim-mission' }),
      };
      const d: ConductorDeps = {
        now,
        dir,
        policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } },
        ports,
        runId: 'sim-run',
      };

      const placed = nodePlace(d);
      if (placed.outcome !== 'placed') {
        return simWorldFailure('placed', `place outcome=${placed.outcome}`);
      }
      const batchId = readLedger(d).goals['LAND-REPAIR-45880']!.batch!;
      nodeHarvest(d);

      const after = readLedger(d);
      const harvestedGoal = after.goals['LAND-REPAIR-45880']!;
      const bodyEndPath = join(dir, 'body-ends', 'LAND-REPAIR-45880.txt');
      const bodyEndExists = existsSync(bodyEndPath);
      const retainedBody = bodyEndExists ? readFileSync(bodyEndPath, 'utf8') : '';
      const summary = harvestedGoal.summary ?? '';

      ctx.recorder.event('sup:proposal-unverified', {
        status: harvestedGoal.status,
        summaryLen: summary.length,
        hasVerifyErr: summary.includes('proposal PR could not be verified: missing proposal PR number'),
        hasRefusalInSummary: summary.includes(REFUSAL_REASON),
        bodyEndExists,
        hasRefusalInBodyEnd: retainedBody.includes(REFUSAL_REASON),
        comments: comments.length,
      });

      if (harvestedGoal.status !== 'autopsy' || after.batches[batchId]!.produced?.['LAND-REPAIR-45880'] !== undefined || after.batches[batchId]!.proposals?.['LAND-REPAIR-45880']?.proposalPr !== undefined || comments.length !== 0) {
        return simWorldFailure('W1: proposal rejected without delivery or comment', `status=${harvestedGoal.status} produced=${after.batches[batchId]!.produced?.['LAND-REPAIR-45880']} proposalPr=${after.batches[batchId]!.proposals?.['LAND-REPAIR-45880']?.proposalPr} comments=${comments.length}`);
      }
      if (!summary.includes('proposal PR could not be verified: missing proposal PR number') || summary.length > 600 || !summary.includes(REFUSAL_REASON) || !bodyEndExists || !retainedBody.includes(REFUSAL_REASON)) {
        return simWorldFailure('W2: summary and body-end retain verification failure and refusal reason', `summary=${summary} bodyEndExists=${bodyEndExists} retainedLen=${retainedBody.length}`);
      }
      if (!bodyEndExists || !retainedBody.includes('Merged PR #61313 (97a84f5aff41)') || !retainedBody.includes(REFUSAL_REASON) || !retainedBody.includes('CHILD_RESULT LAND-REPAIR-45880 pr=none')) {
        return simWorldFailure('body-end retains full child body including merge report and refusal reason', `bodyEndExists=${bodyEndExists} retainedLen=${retainedBody.length}`);
      }

      return { ok: true };
    },
  },
];
