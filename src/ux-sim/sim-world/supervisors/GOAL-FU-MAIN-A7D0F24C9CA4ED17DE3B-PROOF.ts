import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resumeReleaseRun } from '../../../../scripts/release-loop/resume-release.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-A7D0F24C9CA4ED17DE3B-PROOF',
  title: 'Resume uses its saved path and plans partial gates',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'resume'), ledger = join(ctx.universeRoot, 'ledger');
    const repo = resolve(import.meta.dir, '../../../..');
    for (const dir of ['node_modules', 'apps/pwa/node_modules', 'graph-runs/release-loop']) mkdirSync(join(root, dir), { recursive: true });
    mkdirSync(join(ledger, 'release/0.2.18'), { recursive: true });
    const old = 'a'.repeat(40), tip = 'b'.repeat(40);
    const graphId = 'release-loop', versionNode = 'version-release', cutoffNode = 'cutoff', gateNode = 'gate';
    const runFile = join(root, 'graph-runs/release-loop/r.json');
    const plan = join(root, 'release/0.2.18/gate-partial.json');
    const snapshot = {
      graphSha: createHash('sha256').update(readFileSync(join(repo, 'graphs/release/release-loop.yaml'))).digest('hex'),
      recipesSha: createHash('sha256').update(readFileSync(join(repo, 'graphs/release/recipes.yaml'))).digest('hex'),
    };
    writeFileSync(join(ledger, 'release/0.2.18/gate-failures.json'), JSON.stringify({ commit: old, failures: ['src/x.test.ts > slow'] }));
    const writeRun = () => {
      rmSync(join(root, 'release/0.2.18/resume-attempts/r.json'), { force: true });
      writeFileSync(runFile, JSON.stringify({ graphId, runId: 'r', status: 'failed', input: { version: '0.2.18', branchCut: true },
        path: ['version-release', 'cutoff', 'gate'], graphPath: '/elsewhere/wt-release/graphs/release/release-loop.yaml',
        nodes: [{ nodeId: versionNode, ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: '0.2.18', commit: old, branch: 'release/0.2.18' }) },
          { nodeId: cutoffNode, ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' },
          { nodeId: gateNode, ok: false, exit: 1, executed: true, output: '{"outcome":"fail"}' }],
        executed: 1, dryRun: false, statePath: runFile, graphSnapshot: snapshot }));
    };
    let changed = 'scripts/audit.test.ts\n', tick = 0;
    const paths: string[] = [];
    const git = (args: string[]) => args[0] === 'ls-remote' ? `${tip}\trefs/heads/release/0.2.18` : args[0] === 'rev-parse' ? tip : args[0] === 'diff' ? changed : '';
    const graph = (async (path: string) => { paths.push(path); return { status: 'done', runId: 'r' }; }) as never;
    const files: Record<string, string> = { 'scripts/audit.test.ts': '', 'src/x.test.ts': '', 'src/other.test.ts': '' };
    const trafficFile = join(ctx.universeRoot, 'traffic.json');
    writeFileSync(trafficFile, '{}\n');
    const deps = { root, ledgerRoot: ledger, git, trafficFile, isAncestor: () => true, graph,
      now: () => new Date(Date.UTC(2026, 9, 7, 0, 0, tick++)),
      closureTree: () => ({ files: Object.keys(files), read: (path: string) => files[path], preload: [] }) };
    const previousHome = process.env.HOME;
    process.env.HOME = join(ctx.universeRoot, 'home');
    try {
      writeRun();
      const applied = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, deps);
      if (!existsSync(plan)) return simWorldFailure(`partial plan missing: ${JSON.stringify(applied.partial)}`);
      const payload = JSON.parse(readFileSync(plan, 'utf8'));
      ctx.recorder.event('resume.partial', { path: paths[0], partial: applied.partial, files: payload.files });
      if (paths[0] !== '/elsewhere/wt-release/graphs/release/release-loop.yaml' ||
        JSON.stringify(applied.partial) !== JSON.stringify({ requested: true, applied: true, files: 2, plannedFiles: ['scripts/audit.test.ts', 'src/x.test.ts'], priorCommit: old }) ||
        payload.forCommit !== tip || JSON.stringify(payload.files) !== JSON.stringify(['scripts/audit.test.ts', 'src/x.test.ts']))
        return simWorldFailure(`partial resume mismatch: ${JSON.stringify({ paths, partial: applied.partial, payload })}`);
      writeRun(); changed = 'scripts/audit.test.ts\npackage.json\n';
      const fallback = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, deps);
      ctx.recorder.event('resume.fallback', { partial: fallback.partial, planExists: existsSync(plan) });
      if (paths.length !== 2 || paths[1] !== '/elsewhere/wt-release/graphs/release/release-loop.yaml' || fallback.partial.requested !== true || fallback.partial.applied !== false || !fallback.partial.reason?.includes('non-test change') || existsSync(plan))
        return simWorldFailure(`fallback mismatch: ${JSON.stringify({ paths, partial: fallback.partial, planExists: existsSync(plan) })}`);
      return { ok: true };
    } finally {
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    }
  },
}];
