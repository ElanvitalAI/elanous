// FLEET-FINISHES-COMMIT: a body that commits and ends without its receipt loses nothing. The fleet runs the scene that commit added,
// writes the receipt and pushes. A red scene is not pushed, and a body that says it is blocked is not counted as done.
// Real: the child harness driver, git, and the scene command run in the body's checkout. Synthetic: the child process and that checkout's CLI.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBatchGoalBody } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { gitIn, runChild } from './GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF.js';

const PACK = 'src/ux-sim/worlds/packs/ops/part.yaml';
/** The checkout's CLI: `sim run ops/PART` is green when the file `part` says good. */
const CLI = { 'bin/elanous.mjs': `import { readFileSync } from 'node:fs';
const good = process.argv.slice(2).join(' ') === 'sim run ops/PART' && readFileSync('part', 'utf8') === 'good';
console.log(good ? 'GREEN ops/PART pass 5/5' : 'RED ops/PART pass 0/5');
process.exit(good ? 0 : 1);
` };

function commitPart(cwd: string, text: string): void {
  const git = gitIn(cwd);
  mkdirSync(join(cwd, 'src/ux-sim/worlds/packs/ops'), { recursive: true });
  writeFileSync(join(cwd, PACK), 'schema: 1\nworld: ops\nscenarios:\n  - id: PART\n    module: part.ts\n');
  writeFileSync(join(cwd, 'part'), text);
  git('add', '-A'); git('commit', '-m', 'part');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-FINISHES-COMMIT-PROOF',
  title: 'A commit without a receipt is checked by the fleet and pushed, with no second turn',
  async run(ctx) {
    const got = await runChild(join(ctx.universeRoot, 'green'), (_n, _prompt, cwd) => { commitPart(cwd, 'good'); return 'CHILD_HARNESS_END done part'; }, CLI);
    return got.ok && got.turns === 1 && got.pushed.length === 1 && /refs\/heads\/fleet\/commit-[0-9a-f]{12}$/.test(got.pushed[0]!)
      ? { ok: true } : simWorldFailure('a finished commit was not pushed', JSON.stringify(got));
  },
}, {
  id: 'GOAL-FLEET-FINISHES-COMMIT-PROOF-RED',
  title: 'A commit whose scene is red goes back to the body and is pushed only when green',
  async run(ctx) {
    const prompts: string[] = [];
    const got = await runChild(join(ctx.universeRoot, 'red'), (n, prompt, cwd) => {
      prompts.push(prompt); commitPart(cwd, n === 1 ? 'bad' : 'good'); return 'CHILD_HARNESS_END done part';
    }, CLI);
    const told = prompts[1]?.includes('it is not green: RED ops/PART pass 0/5') === true;
    return got.ok && got.turns === 2 && told && got.pushed.length === 1 ? { ok: true } : simWorldFailure('a red scene was not sent back', JSON.stringify({ ...got, told }));
  },
}, {
  id: 'GOAL-FLEET-FINISHES-COMMIT-PROOF-BLOCKED',
  title: 'A body that commits and says it is blocked is not counted as done, and its commit is kept',
  async run(ctx) {
    const asked: string[] = [];
    const got = await runChild(join(ctx.universeRoot, 'blocked'), () => 'unused', CLI, async ({ cwd, unfinished }) => {
      commitPart(cwd, 'good');
      const reply = 'BLOCKED: the measurement needs another machine';
      for (let gap = await unfinished!(reply); gap; gap = await unfinished!(reply)) { asked.push(gap); if (asked.length > 3) break; }
      return { state: 'done', turns: 1 + asked.length, sessionId: 'S1', reply, reason: 'completed' };
    });
    return !got.ok && asked.length === 1 && got.pushed.length === 1 && got.summary.includes('still blocked')
      ? { ok: true } : simWorldFailure('a blocked body was counted as done', JSON.stringify({ ...got, asked }));
  },
}, {
  id: 'GOAL-FLEET-FINISHES-COMMIT-PROOF-EXISTING-PACK',
  title: 'A commit that adds a scene to an existing pack YAML runs only that new scene and pushes',
  async run(ctx) {
    const cli = {
      [PACK]: 'schema: 1\nworld: ops\nscenarios:\n  - id: EXISTING\n    module: part.ts\n',
      'bin/elanous.mjs': `import { readFileSync } from 'node:fs';
const good = process.argv.slice(2).join(' ') === 'sim run ops/PART-TWO' && readFileSync('part', 'utf8') === 'good';
console.log(good ? 'GREEN ops/PART-TWO pass 5/5' : 'RED pass 0/5');
process.exit(good ? 0 : 1);
`,
    };
    const got = await runChild(join(ctx.universeRoot, 'existing-pack'), (_n, _prompt, cwd) => {
      const git = gitIn(cwd);
      writeFileSync(join(cwd, PACK), 'schema: 1\nworld: ops\nscenarios:\n  - id: EXISTING\n    module: part.ts\n  - id: PART-TWO\n    module: part.ts\n');
      writeFileSync(join(cwd, 'part'), 'good');
      git('add', '-A'); git('commit', '-m', 'part two');
      return 'CHILD_HARNESS_END done part two';
    }, cli);
    return got.ok && got.turns === 1 && got.pushed.length === 1
      ? { ok: true } : simWorldFailure('a new scene in an existing pack YAML was not run', JSON.stringify(got));
  },
}, {
  id: 'GOAL-FLEET-FINISHES-COMMIT-PROOF-BLOCKED-RED',
  title: 'An in-process body that says BLOCKED on a red scene is asked once and ends incomplete',
  async run(ctx) {
    const asked: string[] = [];
    const got = await runChild(join(ctx.universeRoot, 'blocked-red'), () => 'unused', CLI, async ({ cwd, unfinished }) => {
      commitPart(cwd, 'bad');
      const reply = 'BLOCKED: the scene is still red';
      for (let gap = await unfinished!(reply); gap; gap = await unfinished!(reply)) { asked.push(gap); if (asked.length > 3) break; }
      return { state: 'done', turns: 1 + asked.length, sessionId: 'S1', reply, reason: 'completed' };
    });
    return !got.ok && asked.length === 1 && got.pushed.length === 0 && got.summary.includes('still blocked')
      ? { ok: true } : simWorldFailure('a blocked body on a red scene was asked more than once', JSON.stringify({ ...got, asked }));
  },
}, {
  id: 'GOAL-FLEET-FINISHES-COMMIT-PROOF-STOP-SCENE',
  title: 'Stopping a capsule while its scene is running aborts the scene without blocking the event loop',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'stop-scene');
    const repo = join(root, 'repo'), origin = join(root, 'origin.git');
    mkdirSync(join(repo, 'bin'), { recursive: true }); mkdirSync(origin);
    gitIn(origin)('init', '--bare');
    const git = gitIn(repo);
    git('init', '-b', 'main');
    writeFileSync(join(repo, 'bin/elanous.mjs'), `import { writeFileSync } from 'node:fs';
writeFileSync('scene.started', String(process.pid));
setTimeout(() => { console.log('RED ops/PART pass 0/5'); process.exit(1); }, 15000);
`);
    git('add', '-A'); git('commit', '-m', 'base');
    git('remote', 'add', 'origin', origin); git('push', 'origin', 'main');
    const body = resolveBatchGoalBody({ verb: 'make', deliverable: 'code' }, { verbs: ['make'], completions: [], codeCompletions: [], deliverableCompletion: {}, deliverables: { code: false } });
    if (!body.ok) throw new Error('the CODE goal has no body');
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'one', repo, universe: 'test' }),
      stateRoot: join(root, 'state'), configDir: join(root, 'state') }, loadElanWorkdirPolicy());
    let worktree = '';
    const driver = createChildHarnessFleetDriver(realChildHarnessHost, {
      afterDone: null, salvagePushPolicy: null, shipToHqPolicy: null,
      continueSettings: { maxContinues: 3, perTurnWallMs: 900_000 },
      async runBody({ cwd, unfinished }) {
        worktree = cwd;
        commitPart(cwd, 'good');
        const reply = 'CHILD_HARNESS_END done part';
        await unfinished!(reply);
        return { state: 'done', turns: 1, sessionId: 'S1', reply, reason: 'done' };
      },
    });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const startedAt = Date.now();
    const run = await driver.spawn({ goal: 'Add one file', owner: 'sim', params: { repo, workdir, ...body.params } }, policy, () => {});
    const deadline = startedAt + 10_000;
    while ((!worktree || !existsSync(join(worktree, 'scene.started'))) && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    const started = !!worktree && existsSync(join(worktree, 'scene.started'));
    const stopAt = Date.now();
    await driver.stop(run.ref, 'user stop');
    const stopMs = Date.now() - stopAt;
    const totalMs = Date.now() - startedAt;
    await driver.cleanup!(run.ref, policy);
    const result = (await driver.collect(run.ref, policy, 'done')).result!;
    const pushed = git('ls-remote', '--heads', 'origin').split('\n').filter(l => !l.endsWith('/main'));
    return started && totalMs < 10_000 && stopMs < 5_000 && !result.ok && pushed.length === 0
      ? { ok: true }
      : simWorldFailure('scene stop blocked or failed to abort', JSON.stringify({ started, totalMs, stopMs, ok: result.ok, summary: result.summary, pushed }));
  },
}, {
  id: 'GOAL-FLEET-FINISHES-COMMIT-PROOF-BODY-WRAP-FLEET-STEP',
  title: 'A body that commits and ends blocked on a fleet step (push/PR) avoids a body-wrap work retry (the current self-check may still ask)',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fleet-step-blocked');
    const repo = join(root, 'repo'), origin = join(root, 'origin.git');
    mkdirSync(repo, { recursive: true }); mkdirSync(origin);
    gitIn(origin)('init', '--bare');
    const git = gitIn(repo);
    git('init', '-b', 'main');
    git('commit', '--allow-empty', '-m', 'base');
    git('remote', 'add', 'origin', origin); git('push', 'origin', 'main');
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'one', repo, universe: 'test' }),
      stateRoot: join(root, 'state'), configDir: join(root, 'state') }, loadElanWorkdirPolicy());
    let n = 0;
    const prompts: string[] = [];
    const { EventEmitter } = await import('node:events');
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost,
      openDraftPr: () => 'https://example.invalid/org/repo/pull/1',
      start(argv, cwd) {
        const child = new EventEmitter() as InstanceType<typeof EventEmitter> & { stdout: InstanceType<typeof EventEmitter>; stderr: InstanceType<typeof EventEmitter>; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => {
          n += 1;
          prompts.push(argv.join(' '));
          try { if (n === 1) commitPart(cwd, 'good'); } catch (error) { child.stderr.emit('data', Buffer.from(String(error))); child.emit('close', 1); return; }
          const reply = 'Committed.\nCHILD_HARNESS_END blocked cannot push or open a PR from this host';
          child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: 'same', reply })}\n`));
          child.emit('close', 0);
        }, 0);
        return child as unknown as import('node:child_process').ChildProcess;
      },
    }, { afterDone: null, shipToHqPolicy: null, bodyWrap: true, env: {}, askBrain: async () => null, continueSettings: { maxContinues: 0, perTurnWallMs: 900_000 } });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const run = await driver.spawn({ goal: 'Add one file', owner: 'sim', params: { repo, workdir, runtime: 'eln-model' } }, policy, () => {});
    await driver.cleanup!(run.ref, policy);
    const result = (await driver.collect(run.ref, policy, 'done')).result!;
    const pushed = git('ls-remote', '--heads', 'origin').split('\n').filter(l => !l.endsWith('/main'));
    return n >= 1 && pushed.length === 1 && !prompts.some(p => p.includes('The goal is still open'))
      ? { ok: true }
      : simWorldFailure('fleet-step blocked triggered body-wrap work retry', JSON.stringify({ n, pushed, ok: result.ok, summary: result.summary, prompts }));
  },
}];
