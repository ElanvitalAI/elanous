import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { lintAgentDir } from './agent-yaml.js';

const graphs = join(import.meta.dir, '../../../graphs');

test('TC tick has no scale-dispatch node or action', () => {
  const dir = join(graphs, 'loop-agents/tc-super-agent');
  expect(lintAgentDir(dir, { triggersDir: join(graphs, 'triggers') }).errors).toEqual([]);
  const agent = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8'));
  expect(agent.scale).toBeUndefined();
  expect(agent.body.nodes.some((n: { kind: string }) => n.kind === 'loop-scale-out.dispatch')).toBe(false);
  expect(agent.actions.some((a: { id: string }) => a.id === 'scale-dispatch')).toBe(false);
  expect(agent.body.edges.find((e: { from: string }) => e.from === 'organ').map).toMatchObject({ ok: 'act', breach: 'act', unknown: 'act' });
});

test('review loop retains its existing review action', () => {
  const dir = join(graphs, 'loop-agents/review-loop');
  expect(lintAgentDir(dir, { triggersDir: join(graphs, 'triggers') }).errors).toEqual([]);
  const agent = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8'));
  expect(agent.capabilities.some((c: { doors: string[] }) => c.doors.includes('self.review'))).toBe(true);
});
