// FLEET-PR-OPEN-READY — Fleet capsule PRs open ready when own pregate is GREEN and draft with reason when unverified
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
      const gated: Array<{ checkout: string; head: string }> = [];
      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true,
        prHead: () => ({ branch: 'self-impl/nested', head: git(nestedRepo, 'rev-parse', 'self-impl/nested').trim(), state: 'OPEN', crossRepository: false }) }, {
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

      const policyText = readFileSync(join(TREE, 'graphs', 'policies', 'fleet-conductor.yaml'), 'utf8');
      const templateHasDraftReason = policyText.includes('Draft reason: awaiting parent pregate');

      const readyOpened = opened[0];
      const draftOpened = opened[1];
      const readyOk = Boolean(
        readyOpened &&
        readyOpened.draft === false &&
        readyOpened.body.includes('Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on gcp4)') &&
        readyOpened.body.includes('"s":"ready"') &&
        readyRes.line === 'salvaged to https://example.invalid/pull/101 (ready · capsule/ready-1)',
      );
      const draftOk = Boolean(
        draftOpened &&
        draftOpened.draft === true &&
        draftOpened.body.includes('Draft reason: capsule pregate skipped: gcp1 is the HQ') &&
        draftOpened.body.includes('"s":"draft"') &&
        draftRes.line === 'salvaged to https://example.invalid/pull/102 (draft · capsule/draft-1)',
      );
      const nestedOk = gated.length === 1 && gated[0]!.checkout.endsWith('self-impl-nested') && gated[0]!.head !== git(nestedRepo, 'rev-parse', 'main').trim();

      ctx.recorder.event('fleet.pr-open-ready', { readyOk, draftOk, nestedOk, templateHasDraftReason });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: [readyOk, draftOk, nestedOk, templateHasDraftReason].filter(Boolean).length });

      if (!readyOk) return simWorldFailure('ready-open-mismatch', JSON.stringify({ readyOpened, readyLine: readyRes.line }));
      if (!draftOk) return simWorldFailure('draft-reason-mismatch', JSON.stringify({ draftOpened, draftLine: draftRes.line }));
      if (!nestedOk) return simWorldFailure('nested-afterdone-skipped', JSON.stringify(gated));
      if (!templateHasDraftReason) return simWorldFailure('template-missing-draft-reason', 'fleet-conductor.yaml missing Draft reason');

      return { ok: true };
    },
  },
];
