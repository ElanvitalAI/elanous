import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnionCompare, subscriptionPorts } from './fleet-union-compare.js';

test('comparison door validates the question and fails closed without subscription dispatch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compare-'));
  try {
    const file = join(dir, 'question.yaml');
    writeFileSync(file, `question: What follows?\nfacts: A is true.\npoints: [The correct conclusion follows from A]\nway:\n  apiVersion: elanous/v1\n  kind: Union\n  metadata: { name: comparison }\n  spec:\n    goal: answer the question\n    bodies: { reader: { needs: { verbs: [research] } } }\n    topology: { pattern: sequential, stages: [{ name: read, body: reader }] }\n    budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }\n    failure: { retry: 0, ladderUp: 0 }\n`);
    let row: unknown;
    const union = new Command('union');
    registerFleetUnionCompare(union, value => { row = value; }, subscriptionPorts({ accounts: async () => [], declared: async () => undefined, credential: async () => null, stream: async () => undefined }));
    await union.parseAsync(['node', 'union', 'compare', '--question', file]);
    expect(row).toEqual({ schema: 'six-ways-compare@1', status: 'not measured', reason: 'no named Codex subscription without paid credits has room on this computer', way: null, alone: null, verdict: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
