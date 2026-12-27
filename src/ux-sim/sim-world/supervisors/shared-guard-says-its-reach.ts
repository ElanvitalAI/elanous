// SHARED-GUARD-SAYS-ITS-REACH: the real counting command against an isolated board and checkout.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { liveShell, readStepContext, runOpsStep, type ShellPort } from '../../../kit/ops-work/step.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { addItem, checklistDevVersion, setItem } from '../../../release-loop/checklist.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { sharedGuardReachGate } from '../../../land-guard/shared-guard-reach.js';
import type { SimWorldScenario } from '../types.js';

const repo = join(import.meta.dir, '..', '..', '..', '..');
const command = join(repo, 'src/worker/shared-guard-reach.ts');
const guardFile = 'src/worker/wrap-author.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHARED-GUARD-SAYS-ITS-REACH',
  title: 'Shared guard reach against an isolated current board',
  async run(ctx) {
    const checkout = join(ctx.universeRoot, 'checkout');
    const board = join(ctx.universeRoot, 'board');
    mkdirSync(join(checkout, 'src/worker'), { recursive: true });
    const guard = readFileSync(join(repo, guardFile), 'utf8');
    writeFileSync(join(checkout, guardFile), guard);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, stdio: 'ignore' });
    git('init', '-q'); git('add', guardFile);
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
    writeFileSync(join(checkout, guardFile), guard.replace('delet(?:e|es|ion)', 'delet(?:e|es|ion|ing)'));
    const version = checklistDevVersion();
    setElanousConfigDir(board);
    try {
      addItem(version, { id: 'REPAIR-ONE', title: 'repair deleting a temporary record', dispatchKind: 'ops' });
      addItem(version, { id: 'REPAIR-TWO', title: 'deleting old temporary rows', dispatchKind: 'ops' });
      addItem(version, { id: 'ALREADY', title: 'deleting customer rows', dispatchKind: 'ops' });
      addItem(version, { id: 'CLOSED', title: 'deleting completed records', dispatchKind: 'ops' });
      setItem(version, 'CLOSED', { status: 'green' }, 'JUD-SIM');
    } finally { resetElanousConfigDir(); }
    const run = (root: string) => spawnSync(process.execPath, [command, '--config-dir', root], {
      cwd: checkout, encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: head }, timeout: 30000,
    });
    const measured = run(board);
    if (measured.status !== 0) return { ok: false, diff: `count command failed: ${measured.stderr}` };
    const result = JSON.parse(measured.stdout) as { total: number; words: Record<string, number> };
    if (result.total !== 2 || JSON.stringify(result.words) !== '{"deleting":2}') return { ok: false, diff: `expected total 2 and deleting 2, got ${measured.stdout}` };
    const again = run(board);
    if (again.status !== 0 || again.stdout !== measured.stdout) return { ok: false, diff: 'same board did not produce the same count' };
    const unknown = run(join(ctx.universeRoot, 'missing-board'));
    if (unknown.status === 0 || !unknown.stderr.includes('unknown') || !unknown.stderr.includes('count by hand')) return { ok: false, diff: `unreadable board was not unknown: ${unknown.stderr}` };
    git('add', guardFile); git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'change guard');
    const proposed = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
    const gate = (body: string, root = board, target = proposed) => sharedGuardReachGate({ repo: checkout, main: head, head: target, body, root, version });
    const missing = gate('No reach line');
    if (missing.ok || !missing.message.includes('body (missing)') || !missing.message.includes('"total":2')) return { ok: false, diff: `missing body accepted: ${JSON.stringify(missing)}` };
    const wrong = gate(`shared-guard-reach: {"version":"${version}","total":1,"words":{"deleting":1}}`);
    if (wrong.ok || !wrong.message.includes('"total":1') || !wrong.message.includes('"total":2')) return { ok: false, diff: `mismatch was not explained: ${JSON.stringify(wrong)}` };
    const correctBody = `shared-guard-reach: {"version":"${version}","total":2,"words":{"deleting":2}}`;
    const good = gate(correctBody);
    if (!good.ok) return { ok: false, diff: `correct body refused: ${JSON.stringify(good)}` };
    // Enter the real direct-land graph; only external shell operations are faked. The new node runs its real shell and CLI.
    const pr = 12345, graph = join(repo, 'graphs/ops/direct-land.yaml');
    const snapshot = snapshotPath(board, { slug: null, cwd: checkout });
    mkdirSync(dirname(snapshot), { recursive: true });
    const runLanding = async (body: string, tag: string) => {
      writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(), prs: [{ number: pr, headRefOid: proposed, body }] }));
      const state = join(ctx.universeRoot, `land-${tag}`); mkdirSync(state, { recursive: true });
      let merged = false, guardOutput = '';
      const shell: ShellPort = async (script, opts) => {
        const node = String(opts.env.OPS_NODE);
        if (node === 'fetch-main') writeFileSync(join(String(opts.env.OPS_RUN_DIR), 'main'), `${head}\n`);
        if (node === 'shared-guard-reach') {
          const answer = await liveShell(script.replace('"$OPS_IN_PR"', '"$OPS_IN_PR" --config-dir "$SIM_BOARD"'), { ...opts, cwd: checkout, env: { ...opts.env, SIM_BOARD: board, OPS_STATE_ROOT: board, ELANOUS_STATE_DIR: board, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_PATH: join(repo, 'node_modules'), HOME: ctx.universeRoot } });
          guardOutput = `${answer.stdout}\n${answer.stderr}`;
          return answer;
        }
        if (node === 'merge') merged = true;
        return { rc: 0, stdout: '', stderr: '', timedOut: false };
      };
      const graphResult = await runGraph(graph, { quiet: true, input: { pr: String(pr), head: proposed, reason: 'synthetic', extra: '/tmp/extra.json', batch_receipt: '/tmp/batch.json' }, deps: {
        root: state, runBash: async (_script: string, opts: { env?: NodeJS.ProcessEnv }) => {
          const env = { ...process.env, ...opts.env, ELANOUS_ACTOR: 'OP' };
          const { ctx: step, doc } = readStepContext(env);
          const result = await runOpsStep(step, doc, { shell, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header, env, now: () => new Date(),
            vars: { stateRoot: state, seatState: join(state, 'seat-state'), runtime: repo }, raise: () => 'opened', pidAlive: pid => pid === process.pid });
          return { stdout: `${JSON.stringify(result)}\n`, stderr: '', exitCode: 0 };
        },
      } as never });
      return { status: graphResult.status, merged, guardOutput };
    };
    const graphMissing = await runLanding('', 'missing');
    if (graphMissing.merged || !graphMissing.guardOutput.includes('body (missing)')) return { ok: false, diff: `graph did not refuse missing body: ${JSON.stringify(graphMissing)}` };
    const graphGood = await runLanding(correctBody, 'correct');
    if (graphGood.status !== 'done' || !graphGood.merged) return { ok: false, diff: `graph refused matching body: ${JSON.stringify(graphGood)}` };
    const unreadable = gate('', join(ctx.universeRoot, 'missing-board'));
    if (unreadable.ok || !unreadable.message.includes('unknown') || !unreadable.message.includes('count by hand')) return { ok: false, diff: `unreadable board: ${JSON.stringify(unreadable)}` };
    const unrelated = gate('', join(ctx.universeRoot, 'missing-board'), head);
    if (!unrelated.ok) return { ok: false, diff: `unchanged guard held: ${JSON.stringify(unrelated)}` };
    writeFileSync(join(checkout, guardFile), guard + '\n// comment change only\n');
    git('add', guardFile); git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'restore words');
    const unchanged = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
    if (!gate('', join(ctx.universeRoot, 'missing-board'), unchanged).ok) return { ok: false, diff: 'guard file changed without word change was held' };
    mkdirSync(join(checkout, 'src/other'), { recursive: true });
    writeFileSync(join(checkout, 'src/other/gate.ts'), 'export const onlyOneDoor = /deleting/;\n');
    git('add', '.'); git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'change one door');
    const oneDoor = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
    if (!gate('', join(ctx.universeRoot, 'missing-board'), oneDoor).ok) return { ok: false, diff: 'single-door change was held' };
    ctx.recorder.event('shared-guard.count', { total: result.total, words: result.words, missing: missing.ok, wrong: wrong.ok, correct: good.ok });
    return { ok: true };
  },
}];
