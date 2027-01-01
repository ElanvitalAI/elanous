// FLEET-PR-OPEN-READY — Fleet capsule PRs open ready when own pregate is GREEN and draft with reason when unverified
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { salvagePush, type SalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TREE = resolve(import.meta.dir, '../../../..');
const SP: SalvagePushPolicy = { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule:' };

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@invalid', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-PR-OPEN-READY',
    title: 'Fleet capsule PRs open ready when own pregate is GREEN and draft with reason when unverified',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const remote = join(root, 'remote.git');
      const work = join(root, 'work');
      mkdirSync(root, { recursive: true });
      git(root, 'init', '--bare', '-q', remote);
      git(root, 'clone', '-q', remote, work);
      writeFileSync(join(work, 'tracked.txt'), 'base\n');
      git(work, 'add', 'tracked.txt');
      git(work, 'commit', '-q', '-m', 'base');
      const baseSha = git(work, 'rev-parse', 'HEAD').trim();
      git(work, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
      git(work, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

      const opened: Array<{ head: string; draft: boolean | undefined; body: string }> = [];
      const ops = {
        git: (args: readonly string[]) => git(work, ...args),
        openDraftPr: (pr: { head: string; base: string; title: string; body: string; draft?: boolean }) => {
          opened.push({ head: pr.head, draft: pr.draft, body: pr.body });
          return `https://example.invalid/pull/${100 + opened.length}`;
        },
      };

      // 1. Own pregate GREEN -> PR created ready from the outset (draft: false, pregate proof in body)
      writeFileSync(join(work, 'tracked.txt'), 'ready-change\n');
      const readyRes = salvagePush({
        id: 'ready-1',
        goal: 'Open ready PR on pregate GREEN (FLEET-PR-OPEN-READY)',
        goalId: 'FLEET-PR-OPEN-READY',
        baseSha,
        end: { state: 'done', turns: 1, sessionId: 's-ready', reply: 'done', reason: 'done without artifact' },
        policy: SP,
        ops,
        pregate: { green: true, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'gcp4' },
      });

      // 1b. Second qualifying capsule with own GREEN pregate -> also opens ready from the outset
      git(work, 'checkout', '-q', baseSha);
      writeFileSync(join(work, 'tracked.txt'), 'ready-change-2\n');
      const readyRes2 = salvagePush({
        id: 'ready-2',
        goal: 'Open second ready PR on pregate GREEN (FLEET-PR-OPEN-READY)',
        goalId: 'FLEET-PR-OPEN-READY',
        baseSha,
        end: { state: 'done', turns: 1, sessionId: 's-ready-2', reply: 'done', reason: 'done without artifact' },
        policy: SP,
        ops,
        pregate: { green: true, status: 'GATES_PASS_REVIEW_REQUIRED', host: 'gcp5' },
      });

      // 2. No pregate -> PR created as draft with clear reason in body
      git(work, 'checkout', '-q', baseSha);
      writeFileSync(join(work, 'tracked.txt'), 'draft-change\n');
      const draftRes = salvagePush({
        id: 'draft-1',
        goal: 'Open draft PR when pregate missing (FLEET-PR-OPEN-READY)',
        goalId: 'FLEET-PR-OPEN-READY',
        baseSha,
        end: { state: 'done', turns: 1, sessionId: 's-draft', reply: 'done', reason: 'done without artifact' },
        policy: SP,
        ops,
        pregate: { green: false, reason: 'capsule pregate skipped: gcp1 is the HQ' },
      });

      // A green check cannot make incomplete work ready for review.
      git(work, 'checkout', '-q', baseSha);
      writeFileSync(join(work, 'tracked.txt'), 'incomplete-change\n');
      const incompleteRes = salvagePush({
        id: 'incomplete-1', goal: 'Finish incomplete work', baseSha,
        end: { state: 'budget', turns: 1, sessionId: 's-incomplete', reply: 'partial', reason: 'tool cap' },
        policy: SP, ops, pregate: { green: true, host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE' },
      });

      // 3. Nested checkout commit -> driver afterDone still gates the nested head (not skipped at baseSha)
      const nestedRepo = join(root, 'nested-repo');
      git(root, 'init', '-q', '-b', 'main', nestedRepo);
      git(nestedRepo, 'commit', '-q', '--allow-empty', '-m', 'base');
      const driverPolicy: FleetDriverPolicy = {
        id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
        collectTailLines: 5, defaultRuntime: 'sh',
        runtimes: {
          sh: ['sh', '-c',
            'wt="$PWD.worktrees/self-impl-nested" && git worktree add -q -b self-impl/nested "$wt" HEAD && git -C "$wt" -c user.name=sim -c user.email=sim@invalid -c commit.gpgsign=false commit -q --allow-empty -m nested && echo {goal}'],
        },
        cost: { rssMb: null, minutes: null, source: 'sim' },
        workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
      };
      // This scene tests nested after-done checks independently of the host's fleet policy.
      const policyPath = join(root, 'fleet-policy.yaml');
      const sourcePolicy = readFileSync(join(TREE, 'graphs', 'policies', 'worker-fleet.yaml'), 'utf8');
      writeFileSync(policyPath, sourcePolicy.replace(/capsule_outer_checks_only:\s*true/, 'capsule_outer_checks_only: false'));
      for (const module of ['capsule-rules-gate.yaml', 'capsule-background-wait.yaml', 'capsule-repair-target.yaml', 'capsule-salvage-push.yaml']) {
        copyFileSync(join(TREE, 'graphs', 'policies', module), join(root, module));
      }
      const gated: Array<{ checkout: string; head: string }> = [];
      const cleanEnv = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => k !== 'ELANOUS_UNIVERSE_HEAD_SHA' && k !== 'ELANOUS_UNIVERSE_PATCH_HASH'),
      );
      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true,
        prHead: () => ({ branch: 'self-impl/nested', head: git(nestedRepo, 'rev-parse', 'self-impl/nested').trim(), state: 'OPEN', crossRepository: false }) }, {
        policyPath,
        env: cleanEnv,
        salvagePushPolicy: null,
        afterDone: async (checkout, head) => {
          gated.push({ checkout, head });
          return { state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · #101 ready' };
        },
      });
      const spawned = await driver.spawn({
        goal: 'CHILD_HARNESS_END done nested https://github.com/o/r/pull/50401 sha 0123456789abcdef receipt artifacts/receipt.json',
        owner: 'sim',
        params: { repo: nestedRepo },
      }, driverPolicy, () => {});
      await driver.cleanup!(spawned.ref, driverPolicy);

      const policyText = ctx.readProduct('graphs/policies/fleet-conductor.yaml');
      const templateHasDraftReason = policyText.includes('Draft reason: awaiting parent pregate');
      const templateAllowsReadyOnGreen =
        policyText.includes('gh pr create --base main --head $(git branch --show-current) --label elanous:fleet') &&
        !policyText.includes('gh pr create --draft --base main --head $(git branch --show-current) --label elanous:fleet');

      const readyOpened = opened[0];
      const readyOpened2 = opened[1];
      const draftOpened = opened[2];
      const readyOk = Boolean(
        readyOpened &&
        readyOpened.draft === false &&
        readyOpened.body.includes('Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on gcp4)') &&
        readyOpened.body.includes('"s":"ready"') &&
        readyRes.line === 'salvaged to https://example.invalid/pull/101 (ready · capsule/ready-1)' &&
        readyOpened2 &&
        readyOpened2.draft === false &&
        readyOpened2.body.includes('Pregate: GREEN (GATES_PASS_REVIEW_REQUIRED on gcp5)') &&
        readyOpened2.body.includes('"s":"ready"') &&
        readyRes2.line === 'salvaged to https://example.invalid/pull/102 (ready · capsule/ready-2)',
      );
      const draftOk = Boolean(
        draftOpened &&
        draftOpened.draft === true &&
        draftOpened.body.includes('Draft reason: capsule pregate skipped: gcp1 is the HQ') &&
        draftOpened.body.includes('"s":"draft"') &&
        draftRes.line === 'salvaged to https://example.invalid/pull/103 (draft · capsule/draft-1)',
      );
      const incompleteOpened = opened[3];
      const incompleteOk = Boolean(incompleteOpened?.draft && incompleteOpened.body.includes('Draft reason: capsule ended budget; finish the work before review.') && incompleteOpened.body.includes('"s":"draft"') && incompleteRes.pushed);
      const nestedOk = gated.length === 1 && gated[0]!.checkout.endsWith('self-impl-nested') && gated[0]!.head !== git(nestedRepo, 'rev-parse', 'main').trim();

      ctx.recorder.event('fleet.pr-open-ready', { readyOk, draftOk, incompleteOk, nestedOk, templateHasDraftReason, templateAllowsReadyOnGreen });
      ctx.recorder.event('simkit.metric', { tasks: 6, completed: [readyOk, draftOk, incompleteOk, nestedOk, templateHasDraftReason, templateAllowsReadyOnGreen].filter(Boolean).length });

      if (!readyOk) return simWorldFailure('ready-open-mismatch', JSON.stringify({ readyOpened, readyOpened2, readyLine: readyRes.line, readyLine2: readyRes2.line }));
      if (!draftOk) return simWorldFailure('draft-reason-mismatch', JSON.stringify({ draftOpened, draftLine: draftRes.line }));
      if (!incompleteOk) return simWorldFailure('incomplete-draft-mismatch', JSON.stringify({ incompleteOpened, incompleteRes }));
      if (!nestedOk) return simWorldFailure('nested-afterdone-skipped', JSON.stringify(gated));
      if (!templateHasDraftReason) return simWorldFailure('template-missing-draft-reason', 'fleet-conductor.yaml missing Draft reason');
      if (!templateAllowsReadyOnGreen) return simWorldFailure('template-forces-draft', 'fleet-conductor.yaml still forces --draft without exception');

      return { ok: true };
    },
  },
];
