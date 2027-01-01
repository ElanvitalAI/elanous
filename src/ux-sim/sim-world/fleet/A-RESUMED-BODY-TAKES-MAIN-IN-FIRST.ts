// A-RESUMED-BODY-TAKES-MAIN-IN-FIRST — a body that goes on from parked work starts on that work with today's main merged in.
// The parked commit of this scene stands 601 commits behind main. Clean: the folder holds main's new file before the body's first
// step, and the checks count from the merge. Clash: nothing is left half merged, and the body's goal tells it to merge first.
// World: the real child-harness driver over a real small repository · the body is played (it looks at its folder and commits).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { CODE_RECEIPT } from '../../../worker/code-deliverable.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { resolveBatchGoalBody } from '../../../worker/fleet-batch.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';
import { writeRulesRepo } from './BODY-HEARS-OF-A-SLIP-BEFORE-IT-ENDS.js';

const BEHIND = 600; // source: #65509's count (resumed goals stood about 650 commits behind main; the scene takes 600 and one that changes a file)

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-RESUMED-BODY-TAKES-MAIN-IN-FIRST',
  title: 'A body that goes on from parked work has today\'s main in its folder before its first step, or is told to merge first',
  async run(ctx) {
    const git = (cwd: string, args: readonly string[]) => {
      const r = gitAt(cwd)([...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', ...args]);
      assert.equal(r.status, 0, `git ${args.join(' ').slice(0, 80)} in ${cwd.split('/').slice(-2).join('/')}: ${r.stderr || r.stdout}`); return r.stdout.trim();
    };
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const seen: Record<string, unknown> = {};
    const play = async (name: string, clash: boolean, mergeHangs = false, mergeSays = 'git merge: spawnSync git ETIMEDOUT') => {
      const root = join(ctx.universeRoot, name), repo = join(root, 'repo'), origin = join(root, 'origin.git');
      mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(origin, { recursive: true });
      git(origin, ['init', '--bare']); git(repo, ['init', '-b', 'main']);
      writeRulesRepo(repo); // the small repository of the rules scene: its own type checker answers green, so the fleet's push goes through
      writeFileSync(join(repo, 'src/shared.ts'), 'export const shared = 0;\n');
      git(repo, ['add', '-A']); git(repo, ['commit', '-m', 'the main of last night']); git(repo, ['remote', 'add', 'origin', origin]);
      const old = git(repo, ['rev-parse', 'HEAD']);
      // the parked work: one commit of an earlier body on last night's main
      git(repo, ['checkout', '-q', '-b', 'parked-work']);
      writeFileSync(join(repo, 'src/parked.ts'), 'export const parked = 1;\n');
      if (clash) writeFileSync(join(repo, 'src/shared.ts'), 'export const shared = 1; // the earlier body\n');
      git(repo, ['add', '-A']); git(repo, ['commit', '-m', 'work an earlier body left']);
      const parkedTip = git(repo, ['rev-parse', 'HEAD']), park = `park/RESUMED-GOAL/${parkedTip.slice(0, 12)}`;
      git(repo, ['branch', park]);
      // main goes on: 600 commits in one stream, then one that brings a new file (and, for the clash, changes the shared one)
      git(repo, ['checkout', '-q', 'main']);
      const stream = Array.from({ length: BEHIND }, (_, at) => { const message = `main moves on ${at + 1}\n`; return `commit refs/heads/main\nmark :${at + 1}\ncommitter Made Up <made-up@example.invalid> ${1_800_000_000 + at} +0000\ndata ${Buffer.byteLength(message)}\n${message}from ${at === 0 ? old : `:${at}`}\n`; }).join('\n');
      const imported = spawnSync('git', ['fast-import', '--quiet'], { cwd: repo, input: `${stream}\n`, encoding: 'utf8' });
      assert.equal(imported.status, 0, `fast-import: ${imported.stderr}`);
      git(repo, ['reset', '-q', '--hard', 'main']);
      writeFileSync(join(repo, 'src/main-new.ts'), 'export const fromMain = true;\n');
      if (clash) writeFileSync(join(repo, 'src/shared.ts'), 'export const shared = 2; // main\n');
      git(repo, ['add', '-A']); git(repo, ['commit', '-m', 'main brings a new file']);
      const mainNow = git(repo, ['rev-parse', 'HEAD']);
      assert.equal(git(repo, ['rev-list', '--count', `${parkedTip}..${mainNow}`]), String(BEHIND + 1), 'the fixture\'s main is not 601 commits ahead of the parked work');
      git(repo, ['push', '-q', 'origin', 'main', park]);

      const body = resolveBatchGoalBody({ verb: 'make', deliverable: 'code' }, { verbs: ['make'], completions: [], codeCompletions: [], deliverableCompletion: {}, deliverables: { code: false } });
      assert.ok(body.ok && body.code);
      const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: name, repo, universe: 'test' }), stateRoot: join(root, 'state'), configDir: join(root, 'state') }, loadElanWorkdirPolicy());
      const goals: string[] = [], lines: string[] = []; let failure: unknown;
      const atStart: { mainFile?: boolean; parkedFile?: boolean; behind?: string; halfMerged?: boolean } = {};
      // a server on which `git merge` does not end: the driver's own limit stops it (played: the call throws as a timed-out git does)
      const hung: number[] = [];
      const gitOfHost: typeof realChildHarnessHost.git = (cwd, args, timeoutMs, env) => {
        if (mergeHangs && args.includes('merge') && !args.includes('--abort')) { hung.push(timeoutMs ?? 0); throw new Error(mergeSays); }
        return realChildHarnessHost.git(cwd, args, timeoutMs, env);
      };
      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, git: gitOfHost, start(argv, cwd, env) {
        const turn = goals.push(argv.join(' '));
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => {
          try {
            // what the body finds in its folder before its first step (a later turn only adds to its work)
            if (turn === 1) atStart.mainFile = existsSync(join(cwd, 'src/main-new.ts')); if (turn === 1) atStart.parkedFile = existsSync(join(cwd, 'src/parked.ts'));
            if (turn === 1) atStart.behind = git(cwd, ['rev-list', '--count', `HEAD..${mainNow}`]);
            if (turn === 1) atStart.halfMerged = git(cwd, ['status', '--porcelain']) !== '' || readFileSync(join(cwd, 'src/shared.ts'), 'utf8').includes('<<<<<<<');
            const base = git(cwd, ['rev-parse', 'HEAD']);
            if (clash && turn === 1) {
              // the body does what its goal tells it first: merge, keep both sides, commit
              const merge = gitAt(cwd)([...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', 'merge', '-q', '--no-edit', mainNow]);
              assert.notEqual(merge.status, 0, 'the clash of this scene merged by itself');
              writeFileSync(join(cwd, 'src/shared.ts'), 'export const shared = 3; // both: the earlier body and main\n');
              git(cwd, ['add', '-A']); git(cwd, ['commit', '-m', 'merge main, keep both']);
            }
            writeFileSync(join(cwd, 'src/work.ts'), `export const work = ${turn};\n`);
            git(cwd, ['add', '-A']); git(cwd, ['commit', '-m', 'the work of the body that goes on']);
            const head = git(cwd, ['rev-parse', 'HEAD']);
            writeFileSync(join(env.ELANOUS_ELAN_ARTIFACTS!, CODE_RECEIPT), JSON.stringify({ kind: 'CODE', branch: `member/${name}`, base, head,
              files: git(cwd, ['diff', '--name-only', base, head]).split('\n').filter(Boolean), tests: { head, command: 'fixture check', exitCode: 0, receipt: 'checked' } }));
            child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: `session-${name}`, reply: 'CHILD_HARNESS_END done fixture ready' })}\n`));
          } catch (e) { failure = e; }
          child.emit('close', failure ? 1 : 0);
        }, 0);
        return child as unknown as ChildProcess;
      } }, { afterDone: null, salvagePushPolicy: null, shipToHqPolicy: null, rulesGatePolicy: null, bodyCheckPolicy: null,
        // the main HQ sent with this run
        env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: mainNow, ELANOUS_UNIVERSE_PATCH_HASH: '' } });
      const cap = await driver.spawn({ goal: 'Go on with the parked fixture work', owner: 'sim', params: { repo, workdir, ...body.params, base: park, context: { fixture: true } } }, policy,
        e => { if (e.kind === 'output' && e.text.includes('resumed work')) lines.push(e.text.trim().replace(/^child harness /u, '')); });
      await driver.cleanup!(cap.ref, policy);
      if (failure) throw failure;
      const result = (await driver.collect(cap.ref, policy, 'done')).result!;
      seen[name] = { ok: result.ok, turns: goals.length, ...(goals[1] ? { secondTurnAsked: goals[1].slice(-300) } : {}), atStart, lines: lines.map(l => l.replace(/[0-9a-f]{12,40}/gu, '<commit>')) };
      return { result, goals, lines, atStart, mainNow, hung };
    };

    // C1: main merges in by itself: the folder has it before the body's first step, and the checks count from the merge
    const clean = await play('clean', false);
    assert.equal(clean.result.ok, true, clean.result.summary);
    assert.deepEqual(clean.atStart, { mainFile: true, parkedFile: true, behind: '0', halfMerged: false }, 'C1: the body did not start on its parked work with main merged in');
    assert.ok(clean.lines.some(l => l.startsWith(`resumed work took main in: ${BEHIND + 1} commits, the checks count from `)), `C1: nothing said that main was taken in · ${JSON.stringify(clean.lines)}`);
    assert.ok(!clean.goals[0]!.includes('does not merge in by itself'), 'C1: a clean merge was told to the body as a clash');

    // E1: main and the parked work meet in one file: nothing half merged, and the body is told to merge first, with the commit and the file
    const meets = await play('clash', true);
    assert.equal(meets.result.ok, true, meets.result.summary);
    assert.deepEqual(meets.atStart, { mainFile: false, parkedFile: true, behind: String(BEHIND + 1), halfMerged: false }, 'E1: the folder was left half merged, or main was forced in');
    for (const part of [`Main has moved ${BEHIND + 1} commits since this work was parked, and it does not merge in by itself (they meet in: src/shared.ts)`, `\`git merge ${meets.mainNow}\``, 'Your first step'])
      assert.ok(meets.goals[0]!.includes(part), `E1: the goal lacks «${part}» · ${meets.goals[0]!.slice(-500)}`);
    assert.ok(meets.lines.some(l => l.startsWith('resumed work could not take main in by itself')), `E1: the clash was not said · ${JSON.stringify(meets.lines)}`);

    // E2: the merge does not end: stopped at the limit, the folder is the parked work, and the body is NOT told to merge by hand
    const hangs = await play('merge-hangs', false, true);
    assert.equal(hangs.result.ok, true, hangs.result.summary);
    assert.deepEqual(hangs.hung, [5 * 60_000], `E2: the merge ran without the five-minute limit · ${JSON.stringify(hangs.hung)}`); // source: DIRECTOR 12-31 (a merge with a limit of 5 minutes)
    assert.deepEqual(hangs.atStart, { mainFile: false, parkedFile: true, behind: String(BEHIND + 1), halfMerged: false }, 'E2: the folder is not the parked work as it was');
    assert.ok(!hangs.goals[0]!.includes('Your first step') && !hangs.goals[0]!.includes('git merge'), `E2: the body was told to merge by hand · ${hangs.goals[0]!.slice(-300)}`);
    assert.ok(hangs.lines.some(l => l.includes('did not end within 5 minutes or failed, the body goes on from the parked commit')), `E2: the stopped merge was not said · ${JSON.stringify(hangs.lines)}`);

    // E3: the store lacks an object: said as that, not as a slow merge, and the body is not told to merge either
    const lacks = await play('object-missing', false, true, 'git merge: fatal: unable to read tree 0123456789abcdef0123456789abcdef01234567');
    assert.equal(lacks.result.ok, true, lacks.result.summary);
    assert.ok(lacks.lines.some(l => l.includes("an object of main is missing in this server's store") && l.includes('the body goes on from the parked commit')), `E3: the missing object was not said · ${JSON.stringify(lacks.lines)}`);
    assert.ok(!lacks.lines.some(l => l.includes('did not end within')), 'E3: a missing object was said as a slow merge');
    assert.ok(!lacks.goals[0]!.includes('Your first step'), 'E3: the body was told to merge by hand');

    ctx.recorder.event('resumed-body.main-first', seen);
    return { ok: true };
  },
}];
