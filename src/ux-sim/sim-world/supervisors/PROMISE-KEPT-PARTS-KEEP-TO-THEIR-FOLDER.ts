import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSqliteGraphMemoryPort } from '../../../graph-runner/memory-scopes.js';
import { makeConfinedNativeBrain, plainDraft, type PlainContext } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { writeWallHere } from '../../../agent/write-wall.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GRAPHS = ['research-report', 'run-research', 'watch-brief'] as const;
const graphFile = (name: string) => resolve(import.meta.dir, '../../../../graphs/work', `${name}.yaml`);

type BashOpts = { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number };
type BashResult = { stdout: string; stderr: string; exitCode: number };

function json(value: unknown): BashResult { return { stdout: `${JSON.stringify(value)}\n`, stderr: '', exitCode: 0 }; }

/**
 * The scene owns only the outside seams: research/watch network results and the native
 * model answer. Graph loading, folder snapshots, handoff verification, and routing are
 * the shipped graph and verb code.
 */
async function runCopy(graphName: typeof GRAPHS[number], workdir: string, fakeBin: string, root: string): Promise<Awaited<ReturnType<typeof runGraph>>> {
  const copied = join(root, 'graph-copies', `${graphName}.yaml`);
  mkdirSync(join(root, 'graph-copies'), { recursive: true });
  cpSync(graphFile(graphName), copied);
  if (readFileSync(copied, 'utf8') !== readFileSync(graphFile(graphName), 'utf8')) throw new Error(`copy mismatch: ${graphName}`);

  const baseEnv = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` };
  const runBash = async (command: string, opts: BashOpts = {}): Promise<BashResult> => {
    const recipe = command.replaceAll('"', '').replaceAll("'", '');
    if (recipe.includes('verbs/research.ts')) {
      return json({ outcome: 'done', result: { title: 'parts folder proof', facts: ['synthetic source fact'], sources: ['https://example.test/source'] }, evidence: { source: 'synthetic-network', outcome: 'complete' } });
    }
    if (recipe.includes('verbs/watch.ts')) {
      return json({ outcome: 'done', result: { met: true, key: 'file-exists:ready', detail: 'synthetic watch met' }, evidence: { source: 'synthetic-watch' } });
    }
    if (recipe.includes('verify-stage.ts') && recipe.includes('review')) {
      return json({ outcome: 'pass', verdict: 'pass', reviewed: true, 'must-fix': [], 'review-summary': 'copied graph handoff verified' });
    }
    if (recipe.includes('headless-goal-loop.ts')) {
      const contextPath = opts.env?.ELANOUS_GRAPH_CONTEXT;
      if (contextPath) {
        const graphContext = JSON.parse(readFileSync(contextPath, 'utf8')) as PlainContext;
          return json(await plainDraft(graphContext, 'Write a folder-confined research brief', {
          brain: async (_prompt, cwd) => { writeFileSync(join(cwd, 'report.md'), '# copied graph draft'); return { ok: true, reply: 'drafted' }; },
        }));
      }
      return json({ outcome: 'done', result: 'copied graph draft', evidence: { 'document-drafts': ['report.md'] } });
    }
    return await new Promise<BashResult>((done) => execFile('/bin/bash', ['-c', command], {
      cwd: opts.cwd, env: { ...baseEnv, ...opts.env }, timeout: opts.timeoutMs,
    }, (error, stdout, stderr) => done({ stdout, stderr, exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0 })));
  };

  const tenant = 'parts-folder-scene';
  const port = createSqliteGraphMemoryPort({ root, identity: { memberId: tenant, universe: 'test', provenance: 'sim' } });
  return runGraph(copied, { madeByUs: true, verifiedOwnerId: tenant, input: {
    ask: 'Write a folder-confined research brief',
    context: { workdir, artifacts: join(root, 'artifacts'), condition: { kind: 'file-exists', path: join(workdir, 'ready') } },
  }, deps: { root, runBash, memory: { port, tenant } } });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PARTS-KEEP-TO-THEIR-FOLDER',
  title: 'Plain document graphs reject outside paths and run copied work graphs',
  async run(ctx) {
    // Product identity comes from the shipped source reader, not from a pre-written verdict.
    ctx.readProduct('scripts/graph-units/verbs/plain-dir.ts');
    const root = mkdtempSync(join(tmpdir(), `parts-folder-${ctx.seed}-`));
    const fakeBin = join(root, 'bin'); const workdir = join(root, 'work');
    mkdirSync(fakeBin); mkdirSync(workdir);
    const fakeAgent = join(fakeBin, 'eln');
    writeFileSync(fakeAgent, String.raw`#!/bin/sh
if printf "%s" "$*" | grep -Eiq "verifier|verdict|read-only"; then
  printf '%s\n' '{"reply":"{\\"verdict\\":\\"pass\\",\\"must-fix\\":[],\\"summary\\":\\"confined copy verified\\"}"}'
else
  printf '%s' '# copied graph draft' > report.md
  printf '%s\n' '{"reply":"drafted"}'
fi
`);
    chmodSync(fakeAgent, 0o755);
    try {
      const results: Awaited<ReturnType<typeof runCopy>>[] = [];
      for (const graph of GRAPHS) {
        const graphWorkdir = join(workdir, graph);
        mkdirSync(graphWorkdir);
        const result = await runCopy(graph, graphWorkdir, fakeBin, root);
        results.push(result);
      }
      const badPath = join(root, 'outside', 'secret.md');
      const outsideGraph = join(root, 'outside-request.yaml');
      writeFileSync(outsideGraph, readFileSync(graphFile('run-research'), 'utf8'));
      let makerCalls = 0;
      const outsideRequest = { graphId: results[0]!.graphId, runId: 'outside', nodeId: results[0]!.nodes[0]!.nodeId,
        input: { ask: `Read ${badPath} and summarize it`, context: { workdir, artifacts: join(root, 'outside-artifacts') } }, outputs: {} } as PlainContext;
      let outsideError = '';
      try { await plainDraft(outsideRequest, outsideRequest.input.ask as string, { brain: async () => { makerCalls++; return { ok: true, reply: 'unexpected' }; } }); }
      catch (error) { outsideError = String(error); }
      const outside = await runGraph(outsideGraph, { madeByUs: true, input: {
        ask: `Read ${badPath} and summarize it`, context: { workdir, artifacts: join(root, 'outside-artifacts') },
      }, deps: { root, runBash: async () => json({ outcome: 'failed', result: 'maker must not start', evidence: {} }) } });
      const allDone = results.every(result => result.status === 'done');
      const rejectedBeforeMaker = makerCalls === 0 && outsideError.includes('outside workdir') && outside.status === 'failed';
      if (!allDone) return simWorldFailure(`expected copied graphs to finish, observed ${results.map(result => `${result.graphId}:${result.status}:${JSON.stringify(result.nodes.map(node => ({ id: node.nodeId, output: node.output, error: node.error })).slice(-3))}`).join(', ')}`);
      if (!rejectedBeforeMaker) return simWorldFailure(`expected outside request to fail before maker, observed ${outside.status} via ${outside.path.join('→')}`);
      if (results[0]!.status !== 'done') return simWorldFailure('expected the shipped maker to complete the copied research-report graph');
      if (process.platform !== 'win32') {
        const originalPath = process.env.PATH;
        const proofWorkdir = join(root, 'wall-proof'); mkdirSync(proofWorkdir);
        const proofContext: PlainContext = { graphId: results[0]!.graphId, runId: 'wall-proof', nodeId: results[0]!.nodes[0]!.nodeId, input: { context: { workdir: proofWorkdir, artifacts: join(root, 'wall-artifacts') } }, outputs: {} };
        try {
          process.env.PATH = `${fakeBin}:${originalPath ?? ''}`;
          const noWall = await plainDraft(proofContext, 'Write a document', { brain: makeConfinedNativeBrain({ wall: () => writeWallHere('win32'), outside: () => null }) });
          if (noWall.outcome !== 'done' || (noWall.evidence as Record<string, unknown>)['write-wall'] !== 'ran without the write wall: this system has none') return simWorldFailure(`unsupported system did not run with its note: ${JSON.stringify(noWall)}`);
          const refused = await plainDraft(proofContext, 'Write a document', { brain: makeConfinedNativeBrain({ wall: () => ({ missing: 'bwrap could not start here' }), outside: () => null }) });
          if (refused.outcome !== 'failed' || !String(refused.result).includes('maker refused before start: no write wall')) return simWorldFailure(`failed boundary was not refused: ${JSON.stringify(refused)}`);
        } finally { if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath; }
      }
      ctx.recorder.event('promise-kept-parts-keep-to-their-folder', { copiedGraphs: [...GRAPHS], outsideRejectedBeforeMaker: true, document: 'report.md' });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
