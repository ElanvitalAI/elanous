// Pin existing train entry points while the parent goal's remaining scope is identified.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as cleanupScenes } from './train-cleanup-completion-record.js';

const repo = resolve(import.meta.dir, '../../../..');
const graphNode = join(repo, 'scripts/train/graph-node.py');
const manager = join(repo, 'scripts/train/legacy/train-manager.py');
const managerProbe = String.raw`
import importlib.util, json, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location('manager', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
m.QUEUE = Path(sys.argv[2])
try:
    print(json.dumps([r.as_dict() for r in m.read_queue()]))
except Exception as exc:
    print(str(exc), file=sys.stderr)
    sys.exit(2)
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-D4E43D756D-REST-OPEN',
  title: 'Existing train callers retain empty and malformed queue behavior',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'train-callers');
      mkdirSync(root, { recursive: true });
      const queue = join(root, 'queue.tsv');
      const context = join(root, 'context.json');
      writeFileSync(queue, '');
      const definition = parseYaml(readFileSync(join(repo, 'graphs/train/train-batch.yaml'), 'utf8')) as {
        graph: { id: string }; entry: string;
      };
      writeFileSync(context, JSON.stringify({ graphId: definition.graph.id, nodeId: definition.entry, input: {
        queue, repo: root, base: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      } }));
      const graph = () => spawnSync('python3', [graphNode], {
        encoding: 'utf8', env: { ...process.env, HOME: root, ELANOUS_GRAPH_CONTEXT: context },
      });
      const managerRead = () => spawnSync('python3', ['-c', managerProbe, manager, queue], {
        encoding: 'utf8', env: { ...process.env, HOME: root },
      });
      for (const run of [graph(), graph()]) {
        assert.equal(run.status, 0, run.stderr);
        const result = JSON.parse(run.stdout.slice(0, run.stdout.lastIndexOf('\n{')));
        assert.deepEqual(result, { schema: 1, base: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          selected: [], deferred: [], excluded: [], liveReady: false, merge: 0, push: 0, gate: 0, land: 0 });
        assert.equal(JSON.parse(run.stdout.slice(run.stdout.lastIndexOf('\n{') + 1)).outcome, 'ok');
      }
      const empty = managerRead();
      assert.equal(empty.status, 0, empty.stderr);
      assert.deepEqual(JSON.parse(empty.stdout), []);
      writeFileSync(queue, 'broken\n');
      const badGraph = graph();
      assert.equal(badGraph.status, 2);
      assert.match(badGraph.stderr, /queue row 1: expected 4 fields/);
      assert.equal(JSON.parse(badGraph.stdout).outcome, 'fail');
      const badManager = managerRead();
      assert.equal(badManager.status, 2);
      assert.match(badManager.stderr, /queue row 1: expected 4 fields/);
      const cleanup = await cleanupScenes[0]!.run(ctx);
      assert.equal(cleanup.ok, true, JSON.stringify(cleanup));
      ctx.recorder.event('train.callers', { empty: 'refused-live', malformed: 'failed', cleanup: 'preserved' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
