import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { playWeave, playDir } from '../../../graph-v2/play/play.js';
import type { SimWorldScenario } from '../types.js';

const yaml = `graph_id: green-play-no-edit
version: 1
entry_node: collect
terminal_nodes: [done, failed]
nodes:
  - { node_id: collect, kind: capability, recipe: none, requires: extract.item@1, max_visits: 1 }
  - { node_id: post, kind: capability, recipe: none, requires: notify.channel@1, max_visits: 1, input: { channel: team, text: hello } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: collect, on: outcome, map: { ok: post, fail: failed } }
  - { from: post, on: outcome, map: { ok: done, fail: failed } }
`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-BROWSER-WEAVE-PLAY-BREAKPOINT-INPUT-NO-EDIT',
  title: 'Continuing a breakpoint unchanged does not add an intervention',
  async run({ universeRoot: root }) {
    const paused = await playWeave({ yaml, root, stopBefore: 'post' });
    if (!paused.ok) throw new Error(paused.error);
    assert.equal(paused.play.status, 'paused', 'setup: paused at breakpoint');
    const ledger = join(playDir(root, paused.play.playId), 'play.jsonl');
    const count = () => readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.kind === 'intervention').length;
    const before = count();
    const continued = await playWeave({ yaml, root, continuePlayId: paused.play.playId });
    if (!continued.ok) throw new Error(continued.error);
    assert.equal(count() - before, 0, 'E1.2 continuing without override adds no intervention row');
    return { ok: true };
  },
}];
