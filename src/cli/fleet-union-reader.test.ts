import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from './fleet-union-cli.js';
import type { liveUnionImplementation } from '../kit/elan-organ/union-impl-live.js';

test('union receipts includes daily reader counts from the chunk book', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-receipts-')), dir = join(root, 'loop-agents', 'grid');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'batch.json'), JSON.stringify({ batch: 'batch', readerDaily: { '2026-12-24': { claude: { questions: 1, agreed: 1, charsIn: 30, charsOut: 10 } } } }));
  const fleet = new Command(), output: unknown[] = [];
  registerFleetUnion(fleet, { root: () => root, execute: (() => { throw new Error('not called'); }) as typeof liveUnionImplementation, print: value => output.push(value) });
  await fleet.parseAsync(['union', 'receipts'], { from: 'user' });
  expect(output).toEqual([[{ kind: 'grid-reader-daily', batch: 'batch', day: '2026-12-24', maker: 'claude', counts: { questions: 1, agreed: 1, charsIn: 30, charsOut: 10 } }]]);
});

test('union choose keeps its plan-only CLI behavior without adding a subcommand', async () => {
  const fleet = new Command(), output: unknown[] = [];
  registerFleetUnion(fleet, { root: () => '/unused', execute: (() => { throw new Error('not called'); }) as typeof liveUnionImplementation, print: value => output.push(value) });
  await fleet.parseAsync(['union', 'choose', '--job', 'debate competing explanations'], { from: 'user' });
  expect(output).toEqual([{
    ok: true,
    plan: {
      pattern: 'group-chat',
      reason: 'Competing explanations need discussion.',
      facts: {
        fixedOrder: false,
        clearPassTest: false,
        independentParts: false,
        needsExpert: false,
        competingExplanations: true,
        sharedBoard: false,
      },
    },
    started: false,
  }]);
});
