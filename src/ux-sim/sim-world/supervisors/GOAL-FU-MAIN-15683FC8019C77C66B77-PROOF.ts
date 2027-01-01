import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { healthyRailHandlers } from '../../../kit/ops-work/rail-fixture.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { readStepContext, runOpsStep, type ShellPort } from '../../../kit/ops-work/step.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const C = 'cccccccccccccccccccccccccccccccccccccccc';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-15683FC8019C77C66B77-PROOF',
  title: 'Rail restarts only on changed installed SHA and retains SHA on failure',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rail-proof');
    const errors: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('rail-proof.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) errors.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const run = async (sha: string, fail = false) => {
      const calls: string[] = [];
      const shell: ShellPort = async (_body, o) => {
        const node = String(o.env.OPS_NODE);
        calls.push(node);
        return { rc: node === 'els-restart' && fail ? 1 : 0, stdout: node === 'fetch' ? `${sha}\n` : node === 'install' ? `local: installed=0.4.3-dev.0 ${sha}\n` : `${node} done\n`, stderr: fail && node === 'els-restart' ? 'synthetic restart failure\n' : '', timedOut: false };
      };
      const deps = { root, inProcessHandlers: healthyRailHandlers, runBash: async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
        const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, ELANOUS_ACTOR: 'OP' };
        const { ctx: step, doc } = readStepContext(env);
        const result = await runOpsStep(step, doc, { shell, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header, env, now: () => new Date('2026-12-01T05:00:00Z'), vars: { stateRoot: root, seatState: join(root, 'seat-state'), runtime: repo }, raise: () => 'opened', pidAlive: pid => pid === process.pid });
        return { stdout: `${JSON.stringify(result)}\n`, stderr: '', exitCode: 0 };
      } };
      const result = await runGraph(join(repo, 'graphs/ops/rail.yaml'), { quiet: true, deps: deps as never });
      return [result.status, calls.filter(node => node === 'els-restart').length];
    };
    check('initial installation', await run(A), ['done', 1]);
    for (let n = 0; n < 4; n++) check(`same SHA ${n + 1}`, await run(A), ['done', 0]);
    check('changed SHA', await run(B), ['done', 1]);
    check('same changed SHA', await run(B), ['done', 0]);
    check('restart failure', await run(C, true), ['failed', 1]);
    const shaFile = join(root, 'ops-graphs/els-refresh-last-local.sha');
    const recordedSha = () => existsSync(shaFile) ? readFileSync(shaFile, 'utf8').trim() : null;
    check('failure retains previous SHA', recordedSha(), B);
    check('retry after failure', await run(C), ['done', 1]);
    check('successful retry records new SHA', recordedSha(), C);
    return errors.length ? { ok: false, reason: 'rail SHA proof failed', diff: errors.join('; ') } : { ok: true };
  },
}];
