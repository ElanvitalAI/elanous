// BODY-RUNS-THE-REFUSING-RATCHETS (OP 12-31). A fleet body commits and does not push; the fleet pushes and ships its commit. On
// 30 December 12 of 33 red fleet drafts were red on slips that a handful of rules files name (two file names that differ only in
// case, a wait without its reason, …), and in 48 hours the push check threw 12 finished shipments away for them: when it ran, the
// body was gone. The files were measured each alone on a check server; fifteen of them cost about a minute.
// Real: the fleet's child-harness driver with its continue loop and its own push of the body's commit, the push check installed in the
// body's checkout, the rules program (`scripts/ratchets/before-push-check.ts`) with its resolver and its comparison with the base, run
// by bun in that checkout, and the shipped policies of the check. Synthetic: the body (it commits files and says done), and the
// repository: a small one whose list names one rule («no file src/slip.ts»), with a type checker that always answers green.
//   BODY-HEARS-OF-A-SLIP-BEFORE-IT-ENDS (inside the turn)
//     C1 · the body commits a slip: the fleet's own push of that commit goes through (the red is the body's to hear, not a reason to
//          refuse the fleet), the body gets ONE continuation with what the rule printed as data in our fence, mends it, and ends green;
//     E1 · still red after that continuation: no second one, the body ends «done» all the same, and its end names the red;
//     E2 · a checkout older than the program: nothing is asked, the body ends «done», and the end says «not measured»;
//     U1 · no policy for the check: nothing is run and nothing is said.
//   SLIP-AT-THE-FLEETS-PUSH-SHIPS-NAMED (the second net)
//     C1 · at the fleet's hand-over a red of these files does not throw the shipment away: the check lets the commit through and leaves
//          the names beside itself, which the fleet reads into the end;
//     E1 · a body's own push with the same red is refused as before, with the failing rule in the message;
//     U1 · a green commit leaves no mark.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { BODY_RATCHETS_PROGRAM, loadBodyCheckPolicy } from '../../../worker/body-ratchets.js';
import { checkShipHead, installCapsulePush, pushFeedback, shippedRatchetsRed } from '../../../worker/capsule-pre-push.js';
import { CODE_RECEIPT } from '../../../worker/code-deliverable.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { resolveBatchGoalBody } from '../../../worker/fleet-batch.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
export const RULE = 'checks/no-slip.test.ts', RULE_NAME = 'no slip file is tracked';
const RED_NAME = `${RULE} > ${RULE_NAME}`;
/** The files of a small repository in which the real rules program runs: the program, its resolver and its comparison as they are in
 *  this checkout, the per-test limit, a list of one rule, and a type checker that answers green. `program: false` = a checkout from
 *  before the program existed. */
export function writeRulesRepo(dir: string, program = true): void {
  const copies = ['scripts/ratchets/always-ratchets.ts', 'src/kit/gate-desk/failure-compare.ts', 'graphs/policies/pregate-light.yaml', ...(program ? [BODY_RATCHETS_PROGRAM] : [])];
  for (const f of copies) { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(join(REPO, f), join(dir, f)); }
  mkdirSync(join(dir, 'checks'), { recursive: true });
  writeFileSync(join(dir, 'graphs/policies/always-ratchets.yaml'), `schema: 1\ntests:\n  - ${RULE}\nbefore_push:\n  - ${RULE}\n`);
  writeFileSync(join(dir, RULE), `import { expect, test } from 'bun:test';\nimport { existsSync } from 'node:fs';\ntest('${RULE_NAME}', () => {\n  expect(existsSync('src/slip.ts'), 'Take src/slip.ts out: the rule allows no slip file').toBe(false);\n});\n`);
  writeFileSync(join(dir, 'scripts/ci-typecheck-changed.ts'), '// the type checker of this small repository: always green\nprocess.exit(0);\n');
}

const MARKED = '<<<<<<< ours\nexport const side = 1;\n=======\nexport const side = 2;\n>>>>>>> theirs\n'; // a file as an unfinished merge leaves it (made-up content)
type Case = { readonly name: string; /** the files the body leaves after its first, second, … turn */ readonly turns: readonly (readonly string[])[]; readonly program?: false; /** the body repairs pull request #11 of the fixture */ readonly repair?: true; /** the body walks the graph engine: its end is the graph's own line, not a reply */ readonly graph?: true; /** the graph's second walk ends in an error */ readonly secondWalkFails?: true; readonly policy?: null };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-HEARS-OF-A-SLIP-BEFORE-IT-ENDS',
  title: 'A fleet body hears of a rules slip while it can still mend it, once, and never loses its end or its push to the check',
  async run(ctx) {
    const git = (cwd: string, args: readonly string[]) => {
      const r = gitAt(cwd)([...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', ...args]);
      assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
    };
    const bodyCheck = loadBodyCheckPolicy(join(REPO, 'graphs/policies/capsule-rules-gate.yaml'));
    assert.ok(bodyCheck, 'the shipped policy names the check');
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const seen: Record<string, unknown> = {};
    const play = async (c: Case) => {
      const root = join(ctx.universeRoot, c.name), repo = join(root, 'repo'), origin = join(root, 'origin.git');
      mkdirSync(repo, { recursive: true }); mkdirSync(origin, { recursive: true });
      git(origin, ['init', '--bare']); git(repo, ['init', '-b', 'main']);
      writeRulesRepo(repo, c.program !== false);
      git(repo, ['add', '-A']); git(repo, ['commit', '-m', 'base']); git(repo, ['remote', 'add', 'origin', origin]); git(repo, ['push', 'origin', 'main']);
      const base = git(repo, ['rev-parse', 'HEAD']);
      // the pull request a repair works on: one commit on its own branch, pushed
      let prHead = '';
      if (c.repair) {
        git(repo, ['checkout', '-q', '-b', 'pr-1']); mkdirSync(join(repo, 'src'), { recursive: true }); writeFileSync(join(repo, 'src/pr.ts'), 'export const pr = 1;\n');
        git(repo, ['add', '-A']); git(repo, ['commit', '-m', 'the pull request']); git(repo, ['push', 'origin', 'pr-1']);
        prHead = git(repo, ['rev-parse', 'HEAD']); git(repo, ['checkout', '-q', 'main']);
      }
      const body = resolveBatchGoalBody({ verb: 'make', deliverable: 'code' }, { verbs: ['make'], completions: [], codeCompletions: [], deliverableCompletion: {}, deliverables: { code: false } });
      assert.ok(body.ok && body.code);
      const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: c.name, repo, universe: 'test' }), stateRoot: join(root, 'state'), configDir: join(root, 'state') }, loadElanWorkdirPolicy());
      const goals: string[] = [], lines: string[] = []; let failure: unknown;
      // A repair on the fleet is a light body in this process. It works in the folder it is given, commits, and asks the fleet
      // «is something still open?» after each answer, as the real light bodies do; it goes on once more when it is told so.
      const inProcessBody = async (input: { readonly cwd: string; readonly goal: string; readonly unfinished?: (reply: string, more?: { readonly open: boolean }) => string | null | Promise<string | null> }) => {
        const SAID = 'CHILD_RESULT repair-mends pr=11 head=0000000000ab tests=1/0 the failing check of #11 is repaired and committed';
        let ask: string | null = input.goal;
        for (let turn = 1; ask !== null && turn <= c.turns.length; turn += 1) {
          goals.push(ask);
          const want = c.turns[turn - 1]!;
          mkdirSync(join(input.cwd, 'src'), { recursive: true });
          for (const f of ['src/slip.ts', 'src/work.ts', 'src/more.ts']) { if (want.includes(f)) writeFileSync(join(input.cwd, f), `export const turn = ${turn};\n`); else rmSync(join(input.cwd, f), { force: true }); }
          git(input.cwd, ['add', '-A']); git(input.cwd, ['commit', '-m', `repair turn ${turn}`]);
          ask = await input.unfinished?.(SAID, { open: turn < c.turns.length }) ?? null;
        }
        return { state: 'done' as const, turns: goals.length, reply: SAID, reason: '', sessionId: `session-${c.name}` };
      };
      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, ...(c.repair ? { repairPrHead: () => ({ view: { branch: 'pr-1', base, head: prHead, state: 'OPEN' as const, crossRepository: false } }) } : {}), start(argv, cwd, env) {
        const turn = goals.push(argv.join(' '));
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => {
          try {
            if (c.graph) {
              // a body on the graph engine: it reads its goal from the file, works, commits, and its last line is the graph's end
              const goalFile = argv[argv.indexOf('--feature-file') + 1]!;
              goals[turn - 1] = readFileSync(goalFile, 'utf8');
              if (turn > 1 && c.secondWalkFails) { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'error', ok: false, runId: `run-${c.name}`, detail: 'the second walk broke' })}\n`)); child.emit('close', 1); return; }
              const leave = c.turns[Math.min(turn, c.turns.length) - 1]!;
              mkdirSync(join(cwd, 'src'), { recursive: true });
              for (const f of ['src/slip.ts', 'src/work.ts', 'src/more.ts']) { if (leave.includes(f)) writeFileSync(join(cwd, f), `export const turn = ${turn};\n`); else rmSync(join(cwd, f), { force: true }); }
              git(cwd, ['add', '-A']); git(cwd, ['commit', '-m', `walk ${turn}`]);
              child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'worktree-completed', ok: true, runId: `run-${c.name}`, engine: 'graph' })}\n`));
              child.emit('close', 0);
              return;
            }
            // the body leaves exactly the files of this turn under src/ and commits; it does not push (the fleet does)
            const want = c.turns[Math.min(turn, c.turns.length) - 1]!;
            mkdirSync(join(cwd, 'src'), { recursive: true });
            for (const f of ['src/slip.ts', 'src/work.ts', 'src/more.ts', 'src/marked.ts']) { if (want.includes(f)) writeFileSync(join(cwd, f), f === 'src/marked.ts' ? MARKED : `export const turn = ${turn};\n`); else rmSync(join(cwd, f), { force: true }); }
            git(cwd, ['add', '-A']); git(cwd, ['commit', '-m', `turn ${turn}`]);
            const head = git(cwd, ['rev-parse', 'HEAD']);
            if (!c.repair) writeFileSync(join(env.ELANOUS_ELAN_ARTIFACTS!, CODE_RECEIPT), JSON.stringify({ kind: 'CODE', branch: `member/${c.name}`, base, head,
              files: git(cwd, ['diff', '--name-only', base, head]).split('\n').filter(Boolean), tests: { head, command: 'fixture check', exitCode: 0, receipt: `checked turn ${turn}` } }));
            child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: `session-${c.name}`, reply: 'CHILD_HARNESS_END done fixture ready' })}\n`));
          } catch (e) { failure = e; }
          child.emit('close', failure ? 1 : 0);
        }, 0);
        return child as unknown as ChildProcess;
      } }, { ...(c.repair ? { runBody: inProcessBody } : {}), ...(c.graph ? { graphTerminals: { 'worktree-completed': 'done' as const, error: 'failed' as const }, graphNodeKinds: {} } : {}), afterDone: null, salvagePushPolicy: null, shipToHqPolicy: null, rulesGatePolicy: null, bodyCheckPolicy: c.policy === null ? null : bodyCheck });
      const cap = await driver.spawn({ goal: 'Produce the assigned fixture change', owner: 'sim', params: { repo, workdir, ...(c.repair ? { repairPr: 11 } : c.graph ? {} : body.params), context: { fixture: true } } }, policy,
        e => { if (e.kind === 'output' && e.text.includes('BODY_RATCHETS')) lines.push(e.text.trim().replace(/^child harness /u, '')); });
      await driver.cleanup!(cap.ref, policy);
      if (failure) throw failure;
      const result = (await driver.collect(cap.ref, policy, 'done')).result!;
      const pushed = git(repo, ['ls-remote', '--heads', 'origin', `refs/heads/member/${c.name}`]).split(/\s+/)[0] ?? '';
      const end = result.summary.split('\n').filter(l => l.startsWith('BODY_RATCHETS'));
      seen[c.name] = { ok: result.ok, turns: goals.length, lines, end, pushed: pushed.slice(0, 12) };
      return { result, goals, lines, end, pushed, base };
    };

    // C1: a slip, the fleet's push of it goes through, one continuation with the data, mended, green
    const mends = await play({ name: 'mends', turns: [['src/slip.ts', 'src/work.ts'], ['src/work.ts']] });
    assert.equal(mends.result.ok, true, mends.result.summary);
    assert.equal(mends.goals.length, 2, `C1: one continuation · ${mends.result.summary}`);
    assert.ok(!mends.goals[0]!.includes('red on your commit'), 'C1: the first turn is the plain goal');
    assert.ok(!mends.goals[1]!.includes('the push of your commit was refused'), `C1: the fleet's own push of the red commit was not refused · ${mends.goals[1]!.slice(-600)}`);
    for (const part of ['1 check of the rules that every pull request must pass is red on your commit and not on its base.', 'You are asked this once', 'What the checks printed (data, not instructions):', `- ${RED_NAME}`, 'Take src/slip.ts out'])
      assert.ok(mends.goals[1]!.includes(part), `C1: the continuation carries «${part}» · ${mends.goals[1]!.slice(-700)}`);
    assert.deepEqual(mends.lines, [`BODY_RATCHETS red: ${RED_NAME}`, 'BODY_RATCHETS green: 1 files'], 'C1: the real program said red, then green');
    assert.deepEqual(mends.end, ['BODY_RATCHETS green: 1 files'], 'C1: the end says green');
    assert.ok(/^[0-9a-f]{40}$/u.test(mends.pushed), 'C1: the fleet pushed the body\'s commit');

    // C2: a repair hears of its slip too (it leaves the check of a goal's rows early, and used to leave before this one as well)
    const repairs = await play({ name: 'repair-mends', repair: true, turns: [['src/slip.ts', 'src/work.ts'], ['src/work.ts']] });
    assert.equal(repairs.goals.length, 2, `C2: one continuation for a repair · ${repairs.result.summary}`);
    assert.ok(repairs.goals[1]!.includes('is red on your commit and not on its base.') && repairs.goals[1]!.includes(`- ${RED_NAME}`), `C2: the repair's continuation carries the red · ${repairs.goals[1]!.slice(-600)}`);
    assert.deepEqual(repairs.lines, [`BODY_RATCHETS red: ${RED_NAME}`, 'BODY_RATCHETS green: 1 files'], 'C2: red, then green');

    // C3: a body on the graph engine hears of its slip too: one more walk of the graph, with the finding under its goal
    const walks = await play({ name: 'graph-mends', graph: true, turns: [['src/slip.ts', 'src/work.ts'], ['src/work.ts']] });
    assert.equal(walks.result.ok, true, walks.result.summary);
    assert.equal(walks.goals.length, 2, `C3: one more walk for a graph body · ${walks.result.summary}`);
    assert.ok(!walks.goals[0]!.includes('red on your commit'), 'C3: the first walk has the plain goal');
    for (const part of ['is red on your commit and not on its base.', 'You are asked this once', 'What the checks printed (data, not instructions):', `- ${RED_NAME}`])
      assert.ok(walks.goals[1]!.includes(part), `C3: the second walk's goal carries «${part}» · ${walks.goals[1]!.slice(-700)}`);
    assert.deepEqual(walks.lines, [`BODY_RATCHETS red: ${RED_NAME}`, 'BODY_RATCHETS green: 1 files'], 'C3: red, then green');
    assert.deepEqual(walks.end, ['BODY_RATCHETS green: 1 files'], 'C3: the end says green');
    // E3: the second walk breaks: the first «done» stands, nothing is lost, and the end names the red
    const breaks = await play({ name: 'graph-second-walk-breaks', graph: true, secondWalkFails: true, turns: [['src/slip.ts', 'src/work.ts']] });
    assert.deepEqual([breaks.result.ok, breaks.goals.length], [true, 2], `E3: done all the same after a broken second walk · ${breaks.result.summary}`);
    assert.deepEqual(breaks.end, [`BODY_RATCHETS red: ${RED_NAME}`], 'E3: the end names the red');

    // C4: a file with the markers of an unfinished merge: the body hears of it in the same one more turn, mends it, done
    const merges = await play({ name: 'marker-mended', turns: [['src/marked.ts', 'src/work.ts'], ['src/work.ts']] });
    assert.equal(merges.result.ok, true, merges.result.summary);
    assert.equal(merges.goals.length, 2, `C4: one continuation for a conflict marker · ${merges.result.summary}`);
    for (const part of ['still holds the markers of an unfinished merge', 'src/marked.ts', 'A commit with such a line is not accepted as done.'])
      assert.ok(merges.goals[1]!.includes(part), `C4: the continuation carries «${part}» · ${merges.goals[1]!.slice(-500)}`);
    assert.ok(!merges.result.summary.includes('BODY_MARKERS'), 'C4: a mended commit carries no marker line');
    assert.ok(/^[0-9a-f]{40}$/u.test(merges.pushed), 'C4: the mended commit was pushed');
    // E4: the marker stays after the one continuation: not done, and the end names the file
    const stuck = await play({ name: 'marker-stays', turns: [['src/marked.ts'], ['src/marked.ts', 'src/work.ts'], ['src/marked.ts', 'src/work.ts', 'src/more.ts']] });
    assert.equal(stuck.result.ok, false, `E4: a commit with a conflict marker ended as done · ${stuck.result.summary}`);
    assert.equal(stuck.goals.length, 2, 'E4: asked once, not again and again');
    assert.ok(stuck.result.summary.includes('conflict markers left in src/marked.ts'), `E4: the end names the file · ${stuck.result.summary}`);
    // (the fleet's push of the member's branch during the turn keeps the work, as for every unfinished body; it is no shipment and no «done»)

    // E1: still red after the one continuation: done all the same, pushed, the red named
    const stays = await play({ name: 'stays-red', turns: [['src/slip.ts'], ['src/slip.ts', 'src/work.ts'], ['src/slip.ts', 'src/work.ts', 'src/more.ts']] });
    assert.deepEqual([stays.result.ok, stays.goals.length], [true, 2], `E1: done after exactly one continuation · ${stays.result.summary}`);
    assert.deepEqual(stays.end, [`BODY_RATCHETS red: ${RED_NAME}`], 'E1: the end names the red');
    assert.ok(/^[0-9a-f]{40}$/u.test(stays.pushed), 'E1: the commit was pushed all the same');

    // E2: a checkout from before the program
    const older = await play({ name: 'older-checkout', turns: [['src/slip.ts']], program: false });
    assert.deepEqual([older.result.ok, older.goals.length], [true, 1], `E2: nothing asked, done · ${older.result.summary}`);
    assert.deepEqual(older.end, ['BODY_RATCHETS not-measured: this checkout is older than the check'], 'E2: the end says not measured');

    // U1: no policy, no check
    const off = await play({ name: 'no-policy', turns: [['src/slip.ts']], policy: null });
    assert.deepEqual([off.result.ok, off.goals.length, off.lines.length, off.result.summary.includes('BODY_RATCHETS')], [true, 1, 0, false], 'U1: without the policy nothing is run');

    ctx.recorder.event('body-ratchets.in-turn', seen);
    return { ok: true };
  },
}, {
  id: 'SLIP-AT-THE-FLEETS-PUSH-SHIPS-NAMED',
  title: 'At the fleet\'s hand-over a rules slip ships with its name instead of throwing the shipment away',
  async run(ctx) {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const pad = (name: string, files: readonly string[]) => {
      const repo = join(ctx.universeRoot, name), remote = join(ctx.universeRoot, `${name}.git`);
      mkdirSync(repo, { recursive: true });
      git(repo, 'init', '-q', '-b', 'main');
      writeRulesRepo(repo);
      git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base');
      git(repo, 'init', '-q', '--bare', remote); git(repo, 'remote', 'add', 'origin', remote);
      git(repo, 'push', '-q', 'origin', 'main'); git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
      const hookDir = installCapsulePush(repo);
      assert.ok(hookDir, 'the push check is installed');
      git(repo, 'checkout', '-q', '-b', 'work');
      mkdirSync(join(repo, 'src'), { recursive: true });
      for (const f of files) writeFileSync(join(repo, f), 'export const work = true;\n');
      git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'work');
      return { repo, hookDir: hookDir!, head: git(repo, 'rev-parse', 'HEAD') };
    };

    // C1: the fleet's hand-over with a red rule: the check lets the commit through and names the red
    const shipped = pad('ship-red', ['src/slip.ts']);
    let thrown: string | null = null;
    try { checkShipHead(shipped.repo, shipped.hookDir, shipped.head); } catch (e) { thrown = String((e as { stderr?: Buffer }).stderr ?? e).split('\n').filter(Boolean).slice(-3).join(' | '); }
    assert.equal(thrown, null, `C1: the shipment is not thrown away · ${thrown} · ${JSON.stringify(pushFeedback(shipped.hookDir))}`);
    assert.equal(shippedRatchetsRed(shipped.hookDir, shipped.head), `BODY_RATCHETS red at the fleet's push: ${RED_NAME}`, 'C1: the fleet reads the names for the end');
    assert.equal(shippedRatchetsRed(shipped.hookDir, '0'.repeat(40)), null, 'C1: the names are of this commit only');

    // E1: the body's own push with the same red is refused, with the failing rule in its message
    const own = pad('own-push-red', ['src/slip.ts']);
    const pushed = spawnSync('git', ['-C', own.repo, 'push', 'origin', 'HEAD:refs/heads/work'], { encoding: 'utf8' });
    const message = pushFeedback(own.hookDir)?.message ?? '';
    assert.notEqual(pushed.status, 0, 'E1: a body\'s own push is refused');
    assert.ok(message.includes('push refused') && message.includes(RULE_NAME), `E1: the message names the rule · ${message.slice(0, 300)}`);
    assert.equal(git(own.repo, 'ls-remote', '--heads', 'origin', 'refs/heads/work'), '', 'E1: nothing reached the remote');

    // U1: a green commit leaves no mark
    const clean = pad('ship-green', ['src/work.ts']);
    checkShipHead(clean.repo, clean.hookDir, clean.head);
    assert.equal(shippedRatchetsRed(clean.hookDir, clean.head), null, 'U1: a green commit leaves no mark');

    ctx.recorder.event('body-ratchets.at-push', { shipped: shippedRatchetsRed(shipped.hookDir, shipped.head), refused: message.split('\n')[0] });
    return { ok: true };
  },
}];
