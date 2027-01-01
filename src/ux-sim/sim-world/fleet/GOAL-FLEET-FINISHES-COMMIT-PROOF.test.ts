import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FLEET-FINISHES-COMMIT-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-finishes-'));
  try { expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

import { completeCodeReceipt, CODE_RECEIPT, keepCodeDeliverable } from '../../../worker/code-deliverable.js';

test('make refuses an unreadable commit count', () => {
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  const receipt = { kind: 'CODE', branch: 'member', base, head, files: ['change.ts'], tests: { head, command: 'test', exitCode: 0, receipt: 'passed' } };
  const git = (args: readonly string[]) => args[0] === 'rev-list' ? 'unknown' : args[0] === 'diff' ? 'change.ts\0' : head;
  expect(() => keepCodeDeliverable(receipt, base, git)).toThrow('CODE has no commits');
});
import { existsSync, readFileSync } from 'node:fs';

test('receipt only follows a green result for the requested scene at an unchanged clean head', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-receipt-'));
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  let dirty = false, scenes = true;
  const git = (args: readonly string[]) => {
    if (args[0] === 'rev-parse') return head;
    if (args[0] === 'status') return dirty ? ' M part' : '';
    if (args[0] === 'ls-tree') return '';
    if (args[0] === 'show') return 'scenarios:\n  - id: PART\n';
    if (args[0] === 'branch') return '';
    if (args[0] === 'diff') return args.includes('--diff-filter=AM') ? (scenes ? 'src/ux-sim/worlds/packs/ops/part.yaml\0' : '') : 'part\0';
    throw new Error(`unexpected git ${args}`);
  };
  try {
    scenes = false;
    await expect(completeCodeReceipt(dir, base, git, () => { throw new Error('must not run'); })).rejects.toThrow('adds no scene');
    scenes = true;
    await expect(completeCodeReceipt(dir, base, git, () => ({ status: 0, output: 'GREEN ops/OTHER pass 5/5' }))).rejects.toThrow('not green');
    await expect(completeCodeReceipt(dir, base, git, () => { dirty = true; return { status: 0, output: 'GREEN ops:ops/PART · pass 5/5' }; })).rejects.toThrow('checkout changed');
    expect(existsSync(join(dir, CODE_RECEIPT))).toBe(false);
    dirty = false;
    await completeCodeReceipt(dir, base, git, () => ({ status: 0, output: 'GREEN ops:ops/PART · pass 5/5' }));
    expect(JSON.parse(readFileSync(join(dir, CODE_RECEIPT), 'utf8')).tests.head).toBe(head);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
