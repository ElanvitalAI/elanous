import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { unionMemberBody } from '../../../kit/elan-organ/union-impl.js';
import { codeSliceBody, loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { simWorldScenarios } from './union-mixed-bodies.js';
import { simWorldScenarios as doorScenarios } from './union-worker-door.js';

test('one union runs several kinds of body', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-mixed-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await runSimKit({ ref: `supervisors/${scene.id}`, seeds: [1], engine: 'graph', isolate: 'inline', parent,
        publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
      expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n')).toBe('green');
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 180_000);

for (const scene of doorScenarios) {
  test(`worker door: ${scene.id}`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'union-door-'));
    try {
      const result = await runSimKit({ ref: `supervisors/${scene.id}`, seeds: [1], engine: 'graph', isolate: 'inline', parent,
        publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
      expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n')).toBe('green');
    } finally { rmSync(parent, { recursive: true, force: true }); }
  }, 180_000);
}

test('a body joins or is refused by policy alone', () => {
  const contract = loadHeteroBodyContract();
  for (const body of contract.codeSlice) expect(unionMemberBody('make', 0, 0, body)).toBe(body);
  expect(() => codeSliceBody(contract, 'elanous')).toThrow('hands back no CODE slice');
  expect(() => unionMemberBody('make', 0, 0, 'nobody')).toThrow('code_slice');
  for (const m of contract.members.filter(m => m.state === 'registered')) expect(() => unionMemberBody('make', 0, 0, m.body)).toThrow(`body ${m.body} is registered and not launched yet: ${m.why}`);
  expect(contract.members.map(m => m.body)).toEqual(['subagent', 'child-harness', 'mission', 'hand', 'ta']);
  // A takeover tries every member that is on and never one that is only registered.
  expect(new Set([0, 1, 2, 3, 4, 5].map(n => unionMemberBody('research', 0, n)))).toEqual(new Set(contract.codeSlice));
  // A failed member goes to another kind of body.
  expect(unionMemberBody('make', 0, 1)).not.toBe(unionMemberBody('make', 0, 0));
});
