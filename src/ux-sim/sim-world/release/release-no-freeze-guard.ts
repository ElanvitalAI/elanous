import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runPublish } from '../../../../scripts/release-loop/publish-node.js';
import type { CommandRunner, GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

interface PublicationEvent {
  name: string;
  main: string;
  branch: string;
  tip: string;
  rejection?: string;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-NO-FREEZE-GUARD-2',
  title: 'Publish the pinned release identity while main advances',
  async run(ctx) {
    const root = ctx.universeRoot;
    const version = '0.4.7';
    const branch = `release/${version}`;
    const cut = 'a'.repeat(40);
    const advanced = 'b'.repeat(40);
    const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as {
      graph_id: string;
      nodes: { node_id: string; recipe: string }[];
    };
    const graphId = graph.graph_id;
    const approvalNode = graph.nodes.find((node) => node.recipe === 'approval:publish')?.node_id;
    const publishNode = graph.nodes.find((node) => node.recipe === 'cmd:publish-command')?.node_id;
    if (!approvalNode || !publishNode) throw new Error('Release graph is missing its publication steps');
    const runId = 'publication-identity';
    const decidedAt = new Date(0).toISOString();
    const approval = { outcome: 'approved', graphId, runId, nodeId: approvalNode, decidedAt };
    const ledger = join(root, 'graph-runs', graphId);
    mkdirSync(ledger, { recursive: true });
    writeFileSync(join(ledger, `${runId}.json`), JSON.stringify({
      graphId, runId, path: [approvalNode, publishNode],
      nodes: [{ nodeId: approvalNode, ok: true, decidedAt, output: JSON.stringify(approval) }],
    }));
    writeFileSync(join(ledger, `${runId}.json.1.decision.json`), JSON.stringify({
      nodeId: approvalNode, decision: 'approved', decidedAt,
    }));

    const events: PublicationEvent[] = [
      { name: 'main-advanced', main: advanced, branch, tip: cut },
      { name: 'cut-sha-changed', main: advanced, branch, tip: advanced, rejection: 'release cut SHA' },
      { name: 'release-branch-substituted', main: advanced, branch: 'release/other', tip: cut, rejection: 'release branch identity' },
    ];
    const previous = process.env.ELANOUS_GRAPH_CONTEXT;
    const previousState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      for (const event of events) {
        const ok = { outcome: 'ok' };
        const context: GraphContext = {
          graphId, runId, nodeId: publishNode,
          input: { version, previousVersion: '0.4.6', branchCut: true },
          outputs: {
            [approvalNode]: approval, gate: { ...ok, commit: cut }, pwa: ok, upgrade: ok, tui: ok,
            'cut-branch': { ...ok, branch: event.branch, commit: cut },
            prepare: { ...ok, commit: cut, out: root },
            docs: { ...ok, branch: `release-docs/${version}` },
          },
        };
        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
        const refs = new Map([['refs/heads/main', event.main], [`refs/heads/${branch}`, event.tip]]);
        let publishCalls = 0;
        let branchReads = 0;
        const run: CommandRunner = (command, args) => {
          let stdout: string;
          if (command === 'git' && args[0] === 'ls-remote') {
            const ref = args.at(-1)!;
            if (ref === `refs/heads/${branch}`) branchReads++;
            stdout = refs.has(ref) ? `${refs.get(ref)}\t${ref}\n` : '';
          } else if (command === 'git' && args[0] === 'show') {
            stdout = args.at(-1)?.endsWith('website/pages.json') ? '{"pages":[]}' : `# ${version}\nSynthetic notes`;
          } else if (command === 'bun' && args.includes('publish')) {
            publishCalls++;
            stdout = JSON.stringify({ ok: true, published: true, tag: `v${version}`, assets: [] });
          } else {
            throw new Error(`Unexpected command: ${command} ${args.join(' ')}`);
          }
          return { status: 0, stdout, stderr: '' };
        };
        const result = runPublish(run, root, undefined, root);
        ctx.recorder.event(event.name, { ...event, outcome: result.outcome, publishCalls, branchReads });
        const matched = event.rejection
          ? result.outcome === 'fail' && result.summary.includes(event.rejection) && publishCalls === 0
          : result.outcome === 'ok' && publishCalls === 1 && branchReads === 1;
        if (!matched) return { ok: false, reason: event.name, diff: JSON.stringify(result) };
      }
      return { ok: true };
    } finally {
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousState;
      if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
      else process.env.ELANOUS_GRAPH_CONTEXT = previous;
    }
  },
}];
