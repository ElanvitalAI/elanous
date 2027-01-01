// PROMISE-KEPT-FLEET-PR-OPEN-READY — Fleet capsules with own GREEN pregate open ready PRs via shipped entry; unverified open draft with reason; HQ reads pregate state
import { join } from 'node:path';
import { parseFleetConductorPolicyText, shipGoalText, writeGoal } from '../../../kit/fleet-conductor/index.js';
import { salvagePush, type SalvagePushPolicy, type SalvagePushOps } from '../../../worker/capsule-salvage-push.js';
import { simWorldFailure, type SimWorldRecorder, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as fleetPrOpenReadyScenarios } from './fleet-pr-open-ready.js';
import { simWorldScenarios as hqPrOpenReadyScenarios } from './fu-edge-fleet-pr-open-ready.js';

const SP: SalvagePushPolicy = { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule:' };

/** The command names the branch the body really stands on: a second attempt has a branch of its own. */
const OWN_BRANCH = '$(git branch --show-current)';

/** Extract the backticked `gh pr create ...` command from step 4 of a rendered implement goal. */
function extractImplementGhPrCreateArgs(goal: string): string[] | null {
  const step4 = goal.split('\n').find((line) => /^\s*4\.\s+Commit\b/.test(line));
  if (!step4) return null;
  const match = step4.match(/`(gh pr create [^`]+)`/);
  if (!match) return null;
  // As a shell reads it: what stands in quotes, or in $( ), is one word.
  const tokens = (match[1]!.match(/"[^"]*"|\$\([^)]*\)|\S+/g) ?? []).map((word) => word.replace(/^"|"$/g, ''));
  return tokens[0] === 'gh' ? tokens.slice(1) : null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-FLEET-PR-OPEN-READY',
    title: 'Fleet capsules with own GREEN pregate open ready PRs via shipped entry; unverified open draft with reason',
    async run(ctx) {
      ctx.readProduct('src/kit/fleet-conductor/index.ts');
      ctx.readProduct('src/worker/capsule-salvage-push.ts');
      const policy = parseFleetConductorPolicyText(ctx.readProduct('graphs/policies/fleet-conductor.yaml'));
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const ghCalls: Array<{ args: string[]; url: string }> = [];
      const runFakeGh = (args: readonly string[]): string => {
        const url = `https://example.invalid/pull/${301 + ghCalls.length}`;
        ghCalls.push({ args: [...args], url });
        return url;
      };

      // 1. Shipped entry (U1): render ordinary implement goals via writeGoal and execute their instructed `gh pr create`
      const goal1 = writeGoal({
        id: 'CAP-READY-1', version: '0.4.28', priority: 'P1',
        title: 'Qualifying capsule 1', done: 'Opens ready PR when own pregate is GREEN',
        kind: 'implement', world: 'fleet',
      }, 'Implement CAP-READY-1.', policy);
      const goal2 = writeGoal({
        id: 'CAP-READY-2', version: '0.4.28', priority: 'P1',
        title: 'Qualifying capsule 2', done: 'Opens ready PR when own pregate is GREEN',
        kind: 'implement', world: 'fleet',
      }, 'Implement CAP-READY-2.', policy);
      const draftGoal = writeGoal({
        id: 'CAP-DRAFT-1', version: '0.4.28', priority: 'P1',
        title: 'Unverified capsule 1', done: 'Opens draft PR with reason when pregate missing',
        kind: 'implement', world: 'fleet',
      }, 'Implement CAP-DRAFT-1.', policy);

      const readyCmd1 = extractImplementGhPrCreateArgs(goal1);
      const readyCmd2 = extractImplementGhPrCreateArgs(goal2);
      const draftCmd = extractImplementGhPrCreateArgs(draftGoal);

      // Execute the exact command rendered by the ordinary implement template for two GREEN-pregate capsules
      if (readyCmd1) {
        runFakeGh([...readyCmd1, '--title', 'feat(fleet): CAP-READY-1', '--body', 'Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on gcp4)']);
      }
      if (readyCmd2) {
        runFakeGh([...readyCmd2, '--title', 'feat(fleet): CAP-READY-2', '--body', 'Pregate: GREEN (GATES_PASS_REVIEW_REQUIRED on gcp5)']);
      }
      // Execute the unverified branch instructed by step 4 ("otherwise pass `--draft` with `Draft reason: awaiting parent pregate`")
      if (draftCmd && draftGoal.includes('otherwise pass `--draft` with `Draft reason: awaiting parent pregate`')) {
        const withDraft = draftCmd.includes('--draft') ? draftCmd : [draftCmd[0]!, draftCmd[1]!, '--draft', ...draftCmd.slice(2)];
        runFakeGh([...withDraft, '--title', 'feat(fleet): CAP-DRAFT-1', '--body', 'Draft reason: awaiting parent pregate']);
      }

      const templateGhReadyCalls = ghCalls.slice(0, 2);
      const templateGhDraftCall = ghCalls[2];

      if (shipGoalText('An unrelated instruction.', policy) !== 'An unrelated instruction.') return simWorldFailure('ship-unrelated-rewrite', 'Unrelated text changed');
      const shippedGoal1 = shipGoalText(goal1, policy);
      const shipRewriteOk = shippedGoal1.includes('commit only: this host has no GitHub access') &&
        !shippedGoal1.includes('gh pr create --base main');

      const implementTemplateOpensReadyOk = Boolean(
        readyCmd1 !== null &&
        readyCmd2 !== null &&
        draftCmd !== null &&
        templateGhReadyCalls.length === 2 &&
        templateGhReadyCalls.every((call) =>
          call.args[0] === 'pr' &&
          call.args[1] === 'create' &&
          !call.args.includes('--draft') &&
          call.args[call.args.indexOf('--base') + 1] === 'main' &&
          call.args[call.args.indexOf('--head') + 1] === OWN_BRANCH &&
          call.args[call.args.indexOf('--label') + 1] === 'elanous:fleet' &&
          call.args.some((a) => a.includes('Pregate: GREEN')),
        ) &&
        [goal1, goal2, draftGoal].every((g) =>
          g.includes('omit `--draft` to open ready when own GREEN pregate evidence is recorded') &&
          g.includes('otherwise pass `--draft` with `Draft reason: awaiting parent pregate`'),
        ) &&
        templateGhDraftCall !== undefined &&
        templateGhDraftCall.args.includes('--draft') &&
        templateGhDraftCall.args[templateGhDraftCall.args.indexOf('--head') + 1] === OWN_BRANCH &&
        templateGhDraftCall.args.some((a) => a.includes('Draft reason: awaiting parent pregate')) &&
        shipRewriteOk,
      );

      // Exercise the real salvage entry with Git and PR boundaries simulated.
      const baseSha = 'base';
      const opened: Array<{ head: string; draft: boolean | undefined; body: string }> = [];
      const ops = {
        git: (args: readonly string[]) => args[0] === 'rev-list' ? '1\n' : args[0] === 'symbolic-ref' ? 'origin/main\n' : '',
        openDraftPr: (pr: { head: string; base: string; title: string; body: string; draft?: boolean }) => {
          opened.push({ head: pr.head, draft: pr.draft, body: pr.body });
          return `https://example.invalid/pull/${200 + opened.length}`;
        },
      };

      const readyRes1 = salvagePush({
        id: 'cap-ready-1', goal: 'Open ready PR 1 (PROMISE-KEPT-FLEET-PR-OPEN-READY)', goalId: 'PROMISE-KEPT-FLEET-PR-OPEN-READY',
        baseSha, end: { state: 'done', turns: 1, sessionId: 's-r1', reply: 'done', reason: 'done without artifact' },
        policy: SP, ops, pregate: { green: true, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'gcp4' },
      });

      const readyRes2 = salvagePush({
        id: 'cap-ready-2', goal: 'Open ready PR 2 (PROMISE-KEPT-FLEET-PR-OPEN-READY)', goalId: 'PROMISE-KEPT-FLEET-PR-OPEN-READY',
        baseSha, end: { state: 'done', turns: 1, sessionId: 's-r2', reply: 'done', reason: 'done without artifact' },
        policy: SP, ops, pregate: { green: true, status: 'GATES_PASS_REVIEW_REQUIRED', host: 'gcp5' },
      });

      const draftSkippedRes = salvagePush({
        id: 'cap-draft-skipped', goal: 'Open draft PR when pregate skipped', goalId: 'PROMISE-KEPT-FLEET-PR-OPEN-READY',
        baseSha, end: { state: 'done', turns: 1, sessionId: 's-ds', reply: 'done', reason: 'done without artifact' },
        policy: SP, ops, pregate: { green: false, reason: 'capsule pregate skipped: gcp1 is the HQ' },
      });

      const draftMissingRes = salvagePush({
        id: 'cap-draft-missing', goal: 'Open draft PR when pregate missing', goalId: 'PROMISE-KEPT-FLEET-PR-OPEN-READY',
        baseSha, end: { state: 'done', turns: 1, sessionId: 's-dm', reply: 'done', reason: 'done without artifact' },
        policy: SP, ops,
      });

    const reasons = [
      'capsule pregate skipped: capsule_self_host disabled',
      'capsule pregate skipped: no HQ declared — cannot tell this host from the HQ',
      'capsule pregate skipped: gcp1 is the HQ — no local pregate here',
      'capsule pregate skipped: no PR for this capsule head',
    ];
    for (const [i, reason] of reasons.entries()) {
      let request: Parameters<SalvagePushOps['openDraftPr']>[0] | undefined;
      const ops: SalvagePushOps = {
        git(args) {
          if (args[0] === 'rev-list') return '1\n';
          if (args[0] === 'symbolic-ref') return 'origin/main\n';
          return '';
        },
        openDraftPr(pr) { request = pr; return 'https://example.invalid/pull/203'; },
      };
      const result = salvagePush({ id: `skipped-${i}`, goal: 'Preserve the work', baseSha: 'base',
        end: { state: 'done', turns: 1, sessionId: 'sim', reply: 'done', reason: 'done without artifact' },
        policy: { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule:' }, ops,
        pregate: { green: false, reason } });
      if (request?.draft !== true || !request.body.includes(`Draft reason: ${reason}`) ||
          !request.body.includes('"s":"draft"') || result.pushed !== true || result.prUrl !== 'https://example.invalid/pull/203' ||
          result.line !== `salvaged to https://example.invalid/pull/203 (draft · capsule/skipped-${i})`)
        return simWorldFailure('skipped-request-mismatch', JSON.stringify({ reason, request, result }));
    }

      const multiReadyOk = Boolean(
        opened[0]?.draft === false &&
        opened[0].body.includes('Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on gcp4)') &&
        opened[0].body.includes('"s":"ready"') &&
        readyRes1.line === 'salvaged to https://example.invalid/pull/201 (ready · capsule/cap-ready-1)' &&
        opened[1]?.draft === false &&
        opened[1].body.includes('Pregate: GREEN (GATES_PASS_REVIEW_REQUIRED on gcp5)') &&
        opened[1].body.includes('"s":"ready"') &&
        readyRes2.line === 'salvaged to https://example.invalid/pull/202 (ready · capsule/cap-ready-2)',
      );

      const draftReasonOk = Boolean(
        opened[2]?.draft === true &&
        opened[2].body.includes('Draft reason: capsule pregate skipped: gcp1 is the HQ') &&
        opened[2].body.includes('"s":"draft"') &&
        draftSkippedRes.line === 'salvaged to https://example.invalid/pull/203 (draft · capsule/cap-draft-skipped)' &&
        opened[3]?.draft === true &&
        opened[3].body.includes('Draft reason: no pregate receipt yet — run pregate before landing.') &&
        opened[3].body.includes('"s":"draft"') &&
        draftMissingRes.line === 'salvaged to https://example.invalid/pull/204 (draft · capsule/cap-draft-missing)',
      );

      const c1GreenReadyAndUnverifiedDraftOk = Boolean(
        implementTemplateOpensReadyOk &&
        multiReadyOk &&
        draftReasonOk,
      );

      // 3. Execute the entire fleet/FLEET-PR-OPEN-READY scene (E1) and verify every check it runs still holds
      const fleetEvents: Array<Record<string, unknown>> = [];
      const subRecorder: SimWorldRecorder = {
        ...ctx.recorder,
        event(kind, data) {
          if (kind === 'fleet.pr-open-ready' && data) fleetEvents.push({ ...data });
          if (kind !== 'simkit.metric') ctx.recorder.event(kind, data);
        },
        step: (node, round) => ctx.recorder.step(node, round),
        seam: (name, input, output) => ctx.recorder.seam(name, input, output),
        wrapSeams: (seams) => ctx.recorder.wrapSeams(seams),
        wrapClaimStore: (store) => ctx.recorder.wrapClaimStore(store),
        finalize: (verdict) => ctx.recorder.finalize(verdict),
      };
      const fleetSceneResult = await fleetPrOpenReadyScenarios[0]!.run({
        ...ctx,
        universeRoot: join(root, 'fleet-pr-open-ready'),
        recorder: subRecorder,
      });
      const fleetChecks = fleetEvents.at(-1);
      const allExistingFleetChecksOk = Boolean(
        fleetSceneResult.ok === true &&
        fleetChecks?.readyOk === true &&
        fleetChecks?.draftOk === true &&
        fleetChecks?.incompleteOk === true &&
        fleetChecks?.nestedOk === true &&
        fleetChecks?.templateHasDraftReason === true &&
        fleetChecks?.templateAllowsReadyOnGreen === true,
      );

      // 4. Execute the HQ publication door scene added in #59418
      const shipped = await hqPrOpenReadyScenarios[0]!.run({
        ...ctx,
        universeRoot: join(root, 'hq'),
        recorder: subRecorder,
      });
      const hqOk = shipped.ok === true;

      ctx.recorder.event('fleet.promise-kept-pr-open-ready', {
        implementTemplateOpensReadyOk,
        c1GreenReadyAndUnverifiedDraftOk,
        allExistingFleetChecksOk,
        multiReadyOk,
        draftReasonOk,
        shipRewriteOk,
        hqOk,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: [implementTemplateOpensReadyOk, c1GreenReadyAndUnverifiedDraftOk, allExistingFleetChecksOk, hqOk].filter(Boolean).length,
      });

      if (!implementTemplateOpensReadyOk) return simWorldFailure('implement-template-does-not-open-ready', JSON.stringify({ templateGhReadyCalls, templateGhDraftCall, shipRewriteOk }));
      if (!(implementTemplateOpensReadyOk && multiReadyOk && draftReasonOk)) return simWorldFailure('c1-green-ready-and-unverified-draft-mismatch', JSON.stringify({ implementTemplateOpensReadyOk, multiReadyOk, draftReasonOk, opened }));
      if (!allExistingFleetChecksOk) return simWorldFailure('fleet-pr-open-ready-regression', JSON.stringify({ fleetSceneResult, fleetChecks }));
      if (!hqOk) return simWorldFailure('fleet-pr-open-hq-regression', JSON.stringify({ shipped }));

      return { ok: true };
    },
  },
];
