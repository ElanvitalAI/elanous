import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { verifyLatestRefresh } from '../ux-sim/sim-world/ops/latest-refresh-static-trigger.js';
import { expandRunTemplate, parseRunInput } from './host-schedule-run.js';

test('the shipped three-minute refresher replaces the seat cron and keeps its reserve after migration', () => {
  const root = mkdtempSync(join(tmpdir(), 'latest-refresh-'));
  try {
    verifyLatestRefresh(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the host schedule recipe runs the current seat’s refresh script and stamps its goal', () => {
  const graph = parse(readFileSync(join(import.meta.dir, '../../graphs/triggers/latest-refresh.yaml'), 'utf8'));
  const node = graph.nodes.find((n: { node_id: string }) => n.node_id === graph.entry_node);
  expect(node.recipe).toBe('cmd:host-schedule-run');
  const input = parseRunInput(node.input);
  expect(expandRunTemplate(input.command, { home: 'home', runtimeRoot: 'runtime', window: 'now',
    vars: { stateRoot: 'state', seatState: 'new seat' } })).toBe('zsh "new seat/OPS/tools/latest-refresh.sh"');
  expect(input.stamp).toBe('{stateRoot}/loops/host-schedule/latest-refresh.stamp');
  expect(graph.loop.goal.path).toBe('{stateRoot}/loops/host-schedule/latest-refresh.stamp');
});
