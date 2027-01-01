import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listKnownGraphUnits } from './generate.js';

const graph = `graph_id: specimen
version: 1
entry_node: start
terminal_nodes: [done, failed]
nodes:
  - { node_id: start, kind: agent, recipe: 'cmd:start', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: start, on: outcome, map: { ok: done, fail: failed } }
`;
const unit = `${graph}unit:\n  inputs: [ask]\n  outputs: [result]\n  exits: [done, failed]\n`;

test('unit inventory observes edits, broken files, deletion and duplicate precedence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unit-inventory-'));
  const first = join(dir, 'a.yaml');
  const second = join(dir, 'b.yaml');
  try {
    writeFileSync(first, unit);
    const expected = [{ id: 'specimen', call: 'specimen@1', inputs: ['ask'], outputs: ['result'], exits: ['done', 'failed'] }];
    expect(listKnownGraphUnits(dir)).toEqual(expected);
    expect(listKnownGraphUnits(dir)).toEqual(expected);
    writeFileSync(first, unit.replace('version: 1', 'version: 2'));
    expect(listKnownGraphUnits(dir)).toEqual([{ id: 'specimen', call: 'specimen@2', inputs: ['ask'], outputs: ['result'], exits: ['done', 'failed'] }]);
    writeFileSync(first, 'bad: [');
    expect(listKnownGraphUnits(dir)).toEqual([]);
    writeFileSync(second, unit);
    const [earlier, later] = [...readdirSync(dir)].sort().map((name) => join(dir, name));
    writeFileSync(earlier!, graph);
    writeFileSync(later!, unit);
    expect(listKnownGraphUnits(dir)).toEqual([]);
    unlinkSync(earlier!);
    expect(listKnownGraphUnits(dir)).toEqual(expected);
    unlinkSync(later!);
    expect(listKnownGraphUnits(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
