import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { plainDraft, plainGate, type PlainContext } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59340-PROOF',
  title: 'Endpoint documentation reaches handoff while outside output is refused',
  async run(ctx) {
    const workdir = join(ctx.universeRoot, 'work');
    const artifacts = join(ctx.universeRoot, 'artifacts');
    const outside = join(ctx.universeRoot, 'outside.md');
    mkdirSync(workdir, { recursive: true });
    writeFileSync(outside, 'original');
    const graph = parseYaml(ctx.readProduct('graphs/units/verbs/make-doc.yaml')) as { graph: { id: string }; nodes: { id: string; recipe: string }[] };
    const draftNode = graph.nodes.find(node => node.recipe === 'cmd:headless-goal-loop');
    if (!draftNode) return simWorldFailure('document draft node missing from graph');
    const input: PlainContext = { graphId: graph.graph.id, runId: 'r', nodeId: draftNode.id, input: { context: { workdir, artifacts } }, outputs: {} };
    let called = 0;
    try {
      await plainDraft(input, `Write to ${outside}`, { brain: async () => { called++; return { ok: true, reply: 'unexpected' }; } });
      return simWorldFailure('outside output request was not refused');
    } catch (e) {
      if (!(e instanceof Error) || !e.message.startsWith('requested path outside workdir:') || called !== 0 || readFileSync(outside, 'utf8') !== 'original') return simWorldFailure('outside output protection failed');
    }
    const ask = 'Document /api/users';
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    const agent = join(bin, 'eln');
    writeFileSync(agent, `#!/bin/sh\nprintf '%s' "$3" > prompt.txt\nprintf '# /api/users' > api.md\nprintf '{"reply":"ok"}\\n'\n`);
    chmodSync(agent, 0o755);
    const contextFile = join(ctx.universeRoot, 'context.json');
    writeFileSync(contextFile, JSON.stringify({ ...input, input: { ...input.input, ask } }));
    const output = execFileSync(process.execPath, [resolve(import.meta.dir, '../../../../scripts/graph-units/verbs/headless-goal-loop.ts')], {
      encoding: 'utf8', env: { ...process.env, ELANOUS_GRAPH_CONTEXT: contextFile, ELANOUS_GRAPH_DRY_RUN: '0', PATH: `${bin}:${process.env.PATH ?? ''}` },
    });
    const draft = JSON.parse(output) as Record<string, unknown>;
    const evidence = draft.evidence as Record<string, unknown>;
    if (draft.outcome !== 'done' || !readFileSync(join(workdir, 'prompt.txt'), 'utf8').includes(ask) || plainGate({ input: { context: { workdir, artifacts, handoff_in: evidence.handoff, handoff_ref: evidence.handoff_ref } }, outputs: {} }).outcome !== 'pass') return simWorldFailure('endpoint document did not reach handoff');
    const world = new LandWorld(ctx.seed);
    try {
      const head = 'a'.repeat(40);
      const pr = world.add({ number: 59340, head, receiptHead: 'b'.repeat(40) });
      await world.tick();
      if (world.merges.size !== 0) return simWorldFailure('stale receipt accepted');
      pr.receiptHead = head;
      await world.tick();
      if (world.merges.get(59340) !== 1 || world.violations.length !== 0) return simWorldFailure('same-head green receipt was not accepted');
      ctx.recorder.event('repair-59340', { handoff: 'pass', outside: 'refused', receipt: 'same-head', head });
      return { ok: true };
    } finally { world.dispose(); }
  },
}];
