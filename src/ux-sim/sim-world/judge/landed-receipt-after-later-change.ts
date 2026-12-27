// LANDED-RECEIPT-AFTER-LATER-CHANGE — Landed repair rounds of one scene file get main receipts despite later edits
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { preferReadableRed } from '../../../cli/land-graph-cli.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { judgeCell, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
import { acceptPullReceipt, makePullReceiptUpload, readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import type { GitRun } from '../../../git-fs/smart-run.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { judgeReceipt } from '../../../land-graph/judge-receipt.js';
import { readMainReceiptProof } from '../../../land-graph/main-receipt-proof.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'LANDED-RECEIPT-AFTER-LATER-CHANGE';
const T0 = Date.parse('2026-12-24T05:00:00Z');
const proof = (ref: string) => ({ kind: 'sim' as const, ref, status: 'new' as const });
const contract: GoalContract = {
  contract: 'goal-contract@1',
  sim: { device: 'judge', status: 'new' },
  core: [{ id: 'C1', claim: 'repaired scene is verified on main', security4: 'none', proof: proof('judge/REPAIRED-SCENE') }],
  edges: [{ id: 'E1', case: 'unlanded or red stays pinned', expect: 'pinned', proof: proof('judge/REPAIRED-SCENE') }],
  universe: [{ id: 'U1', universe: 'test', event: 'two landed repair rounds and one open PR', proof: proof('judge/REPAIRED-SCENE') }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Landed repair rounds of one scene file get main receipts despite later edits',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, `landed-later-${ctx.seed}-`));
      const failures: string[] = [];
      const equal = (name: string, actual: unknown, expected: unknown) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      };

      try {
        const repo = join(root, 'repo');
        const bin = join(root, 'bin');
        const deskRoot = join(root, 'desk');
        mkdirSync(repo, { recursive: true });
        mkdirSync(bin, { recursive: true });
        mkdirSync(deskRoot, { recursive: true });

        const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        const git: GitRun = (args, opts) => {
          const r = spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8', timeout: opts?.timeoutMs ?? 60_000 });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
        };
        const g = (...args: string[]) => {
          const r = git(args);
          if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
          return r.stdout.trim();
        };
        const put = (path: string, text: string) => {
          const p = join(repo, path);
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, text);
        };

        g('init', '-qb', 'main');
        g('config', 'user.name', 'Judge scene');
        g('config', 'user.email', 'judge@invalid');
        requiredSceneFixture(repo, put);
        put('package.json', JSON.stringify({ name: 'landed-receipt-after-later-change-sim' }));
        put('src/ux-sim/sim-world/judge/repaired-scene.ts', 'export const repairRound = 0;\n');
        put('src/ux-sim/worlds/packs/judge/repaired-scene.yaml', 'schema: 1\nworld: judge\nscenarios:\n  - id: REPAIRED-SCENE\n    module: src/ux-sim/sim-world/judge/repaired-scene.ts\n');
        put('src/pass.test.ts', "import { expect, test } from 'bun:test';\ntest('pass', () => expect(true).toBe(true));\n");
        g('add', '-A');
        g('commit', '-qm', 'base');
        const base = g('rev-parse', 'HEAD');

        // Round 1 landed PR (PR 201): repairs the scene file.
        g('checkout', '-qb', 'pr-201', base);
        put('src/ux-sim/sim-world/judge/repaired-scene.ts', "export const repairRound = 1;\nexport const check1 = (f: string[]) => { if (repairRound < 1) f.push('round 1'); };\n");
        put('src/round1.test.ts', "import { expect, test } from 'bun:test';\ntest('round1', () => expect(true).toBe(true));\n");
        g('add', '-A');
        g('commit', '-qm', 'repair round 1');
        const head1 = g('rev-parse', 'HEAD');
        g('checkout', '-q', 'main');
        g('merge', '--no-ff', '-qm', 'land PR 201', 'pr-201');

        // Round 2 landed PR (PR 202): second repair round of the same scene file.
        g('checkout', '-qb', 'pr-202');
        put('src/ux-sim/sim-world/judge/repaired-scene.ts', "export const repairRound = 2;\nexport const check1 = (f: string[]) => { if (repairRound < 1) f.push('round 1'); };\nexport const check2 = (f: string[]) => { if (repairRound < 2) f.push('round 2'); };\n");
        put('src/round2.test.ts', "import { expect, test } from 'bun:test';\ntest('round2', () => expect(true).toBe(true));\n");
        g('add', '-A');
        g('commit', '-qm', 'repair round 2');
        const head2 = g('rev-parse', 'HEAD');
        g('checkout', '-q', 'main');
        g('merge', '--no-ff', '-qm', 'land PR 202', 'pr-202');

        // Landed PR with a red test on main (PR 205).
        g('checkout', '-qb', 'pr-205');
        put('src/failing.test.ts', "import { expect, test } from 'bun:test';\ntest('failing', () => expect(false).toBe(true));\n");
        g('add', '-A');
        g('commit', '-qm', 'land PR 205 red test');
        const headRed = g('rev-parse', 'HEAD');
        g('checkout', '-q', 'main');
        g('merge', '--no-ff', '-qm', 'land PR 205', 'pr-205');

        // A third landed cell is actually reverted before the measured main commit.
        put('src/reverted-product.ts', 'export const shipped = true;\n');
        put('src/reverted.test.ts', "import { expect, test } from 'bun:test';\ntest('reverted', () => expect(true).toBe(true));\n");
        g('add', '-A');
        g('commit', '-qm', 'land PR 207');
        const headReverted = g('rev-parse', 'HEAD');
        g('revert', '--no-edit', headReverted);

        // Later edit on main touching the same scene file after both repair rounds.
        put('src/ux-sim/sim-world/judge/repaired-scene.ts', "export const repairRound = 3;\nexport const check1 = (f: string[]) => { if (repairRound < 1) f.push('round 1'); };\nexport const check2 = (f: string[]) => { if (repairRound < 2) f.push('round 2'); };\nexport const check3 = (f: string[]) => { if (repairRound < 3) f.push('round 3'); };\n");
        g('add', '-A');
        g('commit', '-qm', 'later edit on main');
        const measuredOn = g('rev-parse', 'HEAD');

        // Open PR with a merge conflict against main (PR 204).
        g('checkout', '-qb', 'pr-204', base);
        put('src/ux-sim/sim-world/judge/repaired-scene.ts', 'export const repairRound = -1;\n// conflicting open PR\n');
        put('src/open.test.ts', "import { expect, test } from 'bun:test';\ntest('open', () => expect(true).toBe(true));\n");
        g('add', '-A');
        g('commit', '-qm', 'open conflicting PR 204');
        const headConflict = g('rev-parse', 'HEAD');

        // Unlanded PR not in main (PR 206).
        g('checkout', '-qb', 'pr-206', base);
        put('src/unlanded.test.ts', "import { expect, test } from 'bun:test';\ntest('unlanded', () => expect(true).toBe(true));\n");
        g('add', '-A');
        g('commit', '-qm', 'unlanded PR 206');
        const headUnlanded = g('rev-parse', 'HEAD');

        g('checkout', '-q', 'main');
        g('update-ref', 'refs/remotes/origin/main', measuredOn);

        writeFileSync(
          join(bin, 'bun'),
          `#!/usr/bin/env python3
import os, sys
args = sys.argv[1:]
if args and args[0] in ['-e', 'scripts/ratchets/path-required-scenes.ts']:
    os.execv(${JSON.stringify(process.execPath)}, [${JSON.stringify(process.execPath)}] + args)
if args and args[0] == 'test':
    if any('failing.test.ts' in a for a in args):
        sys.exit(1)
    sys.exit(0)
if args and args[0] != 'install':
    print('{"schema":"simkit-receipt@1","verdict":"green","totals":{"pass":1,"failures":0}}')
sys.exit(0)
`,
          { mode: 0o755 },
        );

        const repoRoot = resolve(import.meta.dir, '../../../..');
        const policies = lintAgentDir(join(repoRoot, 'graphs/loop-agents/judge-butler'), {
          triggersDir: join(repoRoot, 'graphs/triggers'),
        }).compiled?.policies ?? {};
        const kinds = loadJobKinds();
        const store = liveDeskStore(deskRoot);
        const memory = fileMemory(deskRoot);

        const cellOf = (pr: number): CellIn => ({
          id: `C-${pr}`,
          title: `C-${pr}`,
          status: 'yellow',
          evidence: `PR #${pr}`,
          updatedBy: 'OP',
          contract,
        });
        const cells = [cellOf(201), cellOf(202)];

        // PR 201 had an unreachable green and a newer merge-main failure; PR 202 exhausted head remeasures.
        const stranded201 = readPregateReceipt(deskRoot, {}, JSON.stringify({
          pr: 201, head: head1, host: 'old', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [], focused: ['src/round1.test.ts'],
        }));
        const merge201 = readPregateReceipt(deskRoot, { red: true }, JSON.stringify({
          pr: 201, head: head1, host: 'new', status: 'RED', failure: 'merge-main', steps: [{ name: 'merge-main', exit: 1 }], focused: ['src/round1.test.ts'],
        }));
        if (!stranded201 || !merge201) throw new Error('failed to construct PR 201 receipts');
        const picked201 = preferReadableRed(stranded201, [merge201], { readable: () => false, at: r => (r.host === 'new' ? 2 : 1) });

        const facts = new Map<number, PrFacts>([
          [201, {
            pr: 201, merged: true, landedHead: head1, receipt: judgeReceipt(201, picked201, 'unreadable'),
            files: ['src/ux-sim/sim-world/judge/repaired-scene.ts', 'src/round1.test.ts'],
            securityFindings: [],
            binding: { declared: ['C-201'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          }],
          [202, {
            pr: 202, merged: true, landedHead: head2,
            receipt: { head: head2, dir: '/red/202-red', focusedFiles: 1, focused: { pass: 0, fail: 1 } },
            files: ['src/ux-sim/sim-world/judge/repaired-scene.ts', 'src/round2.test.ts'],
            securityFindings: [],
            binding: { declared: ['C-202'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          }],
        ]);
        const state = memory.readState();
        state.version = '0.4.24';
        for (let n = 0; n < 3; n++) state.sent[`remeasure:202:${head2.slice(0, 12)}:old-${n}`] = new Date(T0 - 7_200_000).toISOString();
        memory.writeState(state);

        const view: ButlerView = { now: new Date(T0), version: '0.4.24', main: measuredOn, mainAskJobs: store.list(), cells, prFacts: facts, holds: [], blocks: [], hands: [] };
        const ports: ButlerPorts = {
          memory,
          merged: new Set([201, 202]),
          clockMs: () => T0,
          readCell: id => cells.find(c => c.id === id) ?? null,
          freshFacts: () => facts,
          sign: () => {},
          expireHolds: () => [],
          post: () => null,
          answerHand: () => null,
          escalateHand: () => null,
          desk: {
            submit: (kind, params) => {
              const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, T0);
              return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt };
            },
            collect: () => [],
          },
        };
        await withPolicies(policies, () => runTick(view, ports));

        const askedJobs = store.list().filter(j => j.kind === 'pregate-light' && j.params.on_main === measuredOn);
        equal('U1/C1 judge queues main-receipt jobs for both landed repair rounds', askedJobs.map(j => j.params.pr).sort(), ['201', '202']);

        const runner: GateRemoteRunner = {
          local(_cmd, args) {
            if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' };
            const r = git(args);
            return { rc: r.status, stdout: r.stdout, stderr: r.stderr };
          },
          ssh() { throw new Error('pull trip must not use ssh'); },
        };

        const runPullJob = (key: string, hosts: readonly string[]) => {
          const step = () => runJobOnce(deskRoot, key, Date.now, { pregateBoundary: { runner, seatState: deskRoot, pull: true }, onPregateLightDone() {} });
          for (const host of hosts) {
            const current = store.read(key)!;
            store.write({ ...current, status: 'running', host, startedAt: new Date().toISOString() });
            step();
            const launched = store.read(key)!;
            const envelope = launched.remoteRun && readPullEnvelope(deskRoot, launched.remoteRun.id);
            if (!envelope) {
              failures.push(`${key}/${host}: missing pull envelope`);
              return;
            }
            const command = /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null/u.exec(envelope.script)?.[0];
            if (!command) {
              failures.push(`${key}/${host}: missing emitted workload`);
              return;
            }
            const work = spawnSync('sh', ['-c', command], {
              cwd: repo,
              encoding: 'utf8',
              timeout: 60_000,
              env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, W: deskRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
            });
            const upload = acceptPullReceipt(
              deskRoot,
              makePullReceiptUpload(envelope, { rc: 0, stdout: work.stdout, stderr: work.stderr + `\n__GATE_REMOTE_RC=${work.status ?? 125}\n`, ms: 1 }),
            );
            equal(`${key}/${host} upload`, upload.ok, true);
            step();
          }
        };

        // The reverted cell rides the same real trip as the two overtaken repairs.
        const revertedJob = submit(store, kinds, {
          kind: 'pregate-light', by: 'JUDGE-BUTLER',
          params: { pr: '207', head: headReverted, merged: 'true', main: measuredOn, on_main: measuredOn, scenes: 'judge/repaired-scene' },
        }, T0).job;

        // C1/U1: execute both landed repair rounds on two servers against measuredOn.
        for (const job of askedJobs) {
          if (store.read(job.key)?.status !== 'done') runPullJob(job.key, ['server-a', 'server-b']);
          const pr = Number(job.params.pr);
          const head = job.params.head!;
          const path = store.read(job.key)?.result?.receiptPath;
          const receipt = path ? readPregateReceipt(dirname(path), { expectedPr: pr }) : null;
          equal(`C1/PR ${pr} receipt names checked main`, receipt?.measuredOn, measuredOn);
          equal(`C1/PR ${pr} receipt servers`, receipt?.servers, ['server-a', 'server-b']);
          if (receipt) {
            const mainProof = readMainReceiptProof(git, pr, head, head, measuredOn, () => undefined);
            const f = facts.get(pr)!;
            facts.set(pr, { ...f, receipt: judgeReceipt(pr, receipt, 'unreadable'), mainReceiptProof: mainProof });
            equal(`C1/PR ${pr} judgeCell signs`, judgeCell(cells.find(c => c.id === `C-${pr}`)!, facts, undefined, () => true).kind, 'sign');
          }
        }

        // The desk's measurement is not itself proof that the landing survived: the judge must read it against git.
        const revertedAfter = store.read(revertedJob.key)!;
        const revertedPath = revertedAfter.result?.receiptPath;
        const revertedReceipt = revertedPath ? readPregateReceipt(dirname(revertedPath), { expectedPr: 207 }) : null;
        equal('U1/reverted cell traveled on shared trip', revertedReceipt?.measuredOn, measuredOn);
        equal('U1/reverted cell measured on both servers', revertedReceipt?.servers, ['server-a', 'server-b']);
        const revertedDeps: CollectorDeps = {
          cacheDir: join(root, 'reverted-cache'), merged: new Map([[207, headReverted]]), landedHead: () => headReverted,
          prMeta: () => ({ head: headReverted, files: ['src/reverted-product.ts', 'src/reverted.test.ts'], title: 'C-207', body: 'cell: C-207' }),
          cells: [cellOf(207)], receipt: () => revertedReceipt ? judgeReceipt(207, revertedReceipt, 'unreadable') : null,
          security: () => [], mainReceiptGit: git,
        };
        const revertedFacts = collectPrFacts([207], revertedDeps);
        equal('U1/reverted landing judge reason', revertedFacts.get(207)?.mainReceiptCheck?.reason, 'main-receipt-reverted');
        equal('E1/reverted landing not signed', judgeCell(cellOf(207), revertedFacts).kind, 'missing');

        // E1-1: a red test on that main stays red with its pinned reason.
        const redTestJob = submit(store, kinds, {
          kind: 'pregate-light', by: 'JUDGE-BUTLER',
          params: { pr: '205', head: headRed, merged: 'true', main: measuredOn, on_main: measuredOn },
        }, T0).job;
        runPullJob(redTestJob.key, ['server-a', 'server-b']);
        const redTestAfter = store.read(redTestJob.key)!;
        equal('E1/red test on main stays red', redTestAfter.result?.rc, 1);
        equal('E1/red test pinned reason', redTestAfter.result?.why, 'red');
        equal('E1/red test has no green receipt', redTestAfter.result?.receiptPath ?? null, null);

        // E1-2: an open pull request with a conflict stays red with its pinned merge-main reason.
        const openConflictJob = submit(store, kinds, {
          kind: 'pregate-light', by: 'PR-TRIAGE',
          params: { pr: '204', head: headConflict },
        }, T0).job;
        g('checkout', '-q', '--detach', headConflict);
        runPullJob(openConflictJob.key, ['server-a']);
        g('checkout', '-q', 'main');
        const conflictPath = store.read(openConflictJob.key)?.result?.receiptPath;
        const conflictReceipt = conflictPath ? readPregateReceipt(dirname(conflictPath), { red: true, expectedPr: 204 }) : null;
        equal('E1/open conflicting PR stays red with merge-main', conflictReceipt?.red?.failure, 'merge-main');

        // E1-3: a pull request that is not in main stays red with its pinned reason.
        const unlandedJob = submit(store, kinds, {
          kind: 'pregate-light', by: 'JUDGE-BUTLER',
          params: { pr: '206', head: headUnlanded, merged: 'true', main: measuredOn, on_main: measuredOn },
        }, T0).job;
        runPullJob(unlandedJob.key, ['server-a']);
        const unlandedAfter = store.read(unlandedJob.key)!;
        equal('E1/unlanded PR has no receipt on main', unlandedAfter.result?.receiptPath ?? null, null);
        equal('E1/unlanded PR pinned desk reason', unlandedAfter.result?.why, 'no test file or named scene on this commit');
        const unlandedDeps: CollectorDeps = {
          cacheDir: join(root, 'unlanded-cache'),
          merged: new Map([[206, headUnlanded]]),
          landedHead: () => headUnlanded,
          prMeta: () => ({ head: headUnlanded, files: ['src/unlanded.test.ts'], title: 'C-206', body: 'cell: C-206' }),
          cells: [cellOf(206)],
          receipt: () => ({ pr: 206, head: headUnlanded, measuredOn, servers: ['server-a', 'server-b'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }),
          security: () => [],
          mainReceiptGit: git,
        };
        const unlandedFact = collectPrFacts([206], unlandedDeps).get(206);
        equal('E1/unlanded PR pinned judge reason', unlandedFact?.mainReceiptCheck?.reason, 'main-receipt-landing-missing');

        ctx.recorder.event('judge.landed-receipt-after-later-change', {
          measuredOn,
          askedPrs: askedJobs.map(j => j.params.pr).sort(),
          failures,
        });
        return failures.length ? simWorldFailure(failures.join('\u2028'), failures[0]) : { ok: true };
      } finally {
        spawnSync('chmod', ['-R', 'u+rwX', root]);
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
