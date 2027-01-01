// CAUSE-ELSEWHERE-A700CD11DD — union-spec/run has no static blackboard import into grid
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function staticImportClosure(repo: string, entry: string): { files: string[]; gridHits: string[] } {
  const ts = new Bun.Transpiler({ loader: 'ts' });
  const tsx = new Bun.Transpiler({ loader: 'tsx' });
  const from = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
    const abs = join(repo, file);
    if (!existsSync(abs)) throw new Error(`could not read ${file}`);
    let text = readFileSync(abs, 'utf8');
    if (text.startsWith('#!')) text = text.slice(text.indexOf('\n') + 1);
    for (const { path, kind } of (file.endsWith('x') ? tsx : ts).scanImports(text)) {
      if (kind !== 'import-statement' || !path.startsWith('.')) continue;
      const base = resolve(dirname(abs), path);
      const stem = base.replace(/\.js$/, '');
      const hit = [`${stem}.ts`, `${stem}.tsx`, join(base, 'index.ts')].find(existsSync);
      const next = hit && relative(repo, hit).split(sep).join('/');
      if (next && !from.has(next)) {
        from.set(next, file);
        queue.push(next);
      }
    }
  }
  const gridHits = [...from.keys()].filter(f => f.startsWith('src/kit/grid/')).map(f => {
    const chain: string[] = [];
    for (let at: string | null | undefined = f; at; at = from.get(at)) chain.unshift(at);
    return chain.join(' -> ');
  });
  return { files: [...from.keys()], gridHits };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-A700CD11DD',
    title: 'union-spec/run has no static blackboard import into grid',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');

      // C1: src/kit/union-spec/run.ts static import closure has no blackboard -> grid leak.
      const runClosure = staticImportClosure(repo, 'src/kit/union-spec/run.ts');
      ctx.recorder.event('c1.static-closure', {
        visited: runClosure.files.length,
        hasBlackboard: runClosure.files.includes('src/kit/union-spec/blackboard.ts'),
        gridHits: runClosure.gridHits,
      });
      if (runClosure.files.includes('src/kit/union-spec/blackboard.ts') || runClosure.gridHits.length > 0) {
        return simWorldFailure(
          `C1: static blackboard/grid leak from src/kit/union-spec/run.ts: ${runClosure.gridHits.join('; ') || 'blackboard.ts in static closure'}`,
          'static-grid-leak',
        );
      }

      // U1: shipped shared workflow entry reaches run.ts without bringing src/kit/grid/ into the static graph.
      const workflowClosure = staticImportClosure(repo, 'src/skills/tools/work-together.ts');
      ctx.recorder.event('u1.workflow-closure', {
        visited: workflowClosure.files.length,
        reachesRun: workflowClosure.files.includes('src/kit/union-spec/run.ts'),
        gridHits: workflowClosure.gridHits,
      });
      if (!workflowClosure.files.includes('src/kit/union-spec/run.ts')) {
        return simWorldFailure('U1: work-together.ts no longer reaches src/kit/union-spec/run.ts', 'missing-run-reach');
      }
      if (workflowClosure.gridHits.length > 0) {
        return simWorldFailure(`U1: shared workflow static graph reaches grid: ${workflowClosure.gridHits.join('; ')}`, 'workflow-grid-leak');
      }

      // E1: other patterns and blackboard itself still execute through runPattern.
      const seqSpec = parseUnionSpec(JSON.stringify({
        apiVersion: 'elanous/v1',
        kind: 'Union',
        metadata: { name: 'seq-proof' },
        spec: {
          goal: 'Check sequential pattern',
          bodies: { maker: { needs: { verbs: ['make'] } } },
          topology: { pattern: 'sequential', stages: [{ name: 'step1', body: 'maker' }] },
        },
      }));
      if (Array.isArray(seqSpec)) return simWorldFailure(`E1: invalid sequential spec: ${JSON.stringify(seqSpec)}`);
      const seqResult = await runPattern(seqSpec, {
        now: () => 1,
        record() {},
        async launch() { return { ok: true, output: 'seq-ok' }; },
      });
      if (seqResult.endReason !== 'done') {
        return simWorldFailure(`E1: sequential runPattern failed: ${JSON.stringify(seqResult)}`);
      }

      const boardSpec = parseUnionSpec(JSON.stringify({
        apiVersion: 'elanous/v1',
        kind: 'Union',
        metadata: { name: 'board-proof' },
        spec: {
          goal: 'Check blackboard pattern',
          bodies: { maker: { needs: { verbs: ['make'] } } },
          topology: { pattern: 'blackboard', tasks: ['task1'], workers: [{ name: 'w1', body: 'maker' }], claimFor: '1s' },
          budgets: { wall: '2s', members: 1, gbHours: 1, pace: { maxShare: 1 } },
          failure: { retry: 0, ladderUp: 0 },
        },
      }));
      if (Array.isArray(boardSpec)) return simWorldFailure(`E1: invalid blackboard spec: ${JSON.stringify(boardSpec)}`);
      const boardResult = await runPattern(boardSpec, {
        now: Date.now,
        record() {},
        async launch() { return { ok: true, output: '{"answer":"board-ok","shared":[]}' }; },
      });
      if (boardResult.endReason !== 'done' || boardResult.board?.results.task1 !== 'board-ok') {
        return simWorldFailure(`E1: blackboard runPattern failed: ${JSON.stringify(boardResult)}`);
      }

      ctx.recorder.event('e1.patterns-ok', { seq: seqResult.endReason, board: boardResult.board?.results.task1 });
      return { ok: true };
    },
  },
];
