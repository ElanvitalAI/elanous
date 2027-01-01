import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COREFIX-49704.js';

test('receipt graph preserves the PR scenarios', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'receipt-scenario-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);

test('receipt keeps host and rejects malformed expected members', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-host-'));
  try {
    const parts = [{ part: 'a', units: ['u'], outcome: 'done', files: ['a'], base: null, evidence: ['proof'], host: 'host-1' }];
    for (const [name, expected] of [['valid', ['a']], ['invalid', 42], ['empty', []]] as const) {
      const ledger = join(root, `${name}.jsonl`);
      const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
        quiet: true, input: { ask: 'test', context: { parts, units: ['u'], expected_members: expected, receipt_ledger: ledger, cell: 'test' } }, deps: { root: join(root, name) },
      });
      if (name === 'valid') {
        expect(result.path).toEqual(['aggregate', 'receipt', 'done']);
        expect(JSON.parse(readFileSync(ledger, 'utf8')).details.aggregate.members).toEqual([{ part: 'a', evidence: ['proof'], host: 'host-1' }]);
      } else {
        expect(result.path).toEqual(['aggregate', 'needs-human']);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('receipt preserves both expected members and their distinct hosts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-multi-host-'));
  try {
    const ledger = join(root, 'receipt.jsonl');
    const parts = [
      { part: 'a', units: ['u1'], outcome: 'done', files: ['a'], base: null, evidence: ['proof-a'], host: 'host-1' },
      { part: 'b', units: ['u2'], outcome: 'done', files: ['b'], base: null, evidence: ['proof-b'], host: 'host-2' },
    ];
    const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
      quiet: true, input: { ask: 'test', context: { parts, units: ['u1', 'u2'], expected_members: ['a', 'b'], receipt_ledger: ledger, cell: 'test' } }, deps: { root },
    });
    expect(result.path).toEqual(['aggregate', 'receipt', 'done']);
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('PASS');
    expect(rows[0].details.aggregate.members).toEqual([{ part: 'a', evidence: ['proof-a'], host: 'host-1' }, { part: 'b', evidence: ['proof-b'], host: 'host-2' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('receipt write failure does not report done', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-write-failure-'));
  try {
    const parts = [{ part: 'a', units: ['u'], outcome: 'done', files: ['a'], base: null, evidence: ['proof'], host: 'host-1' }];
    const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
      quiet: true, input: { ask: 'test', context: { parts, units: ['u'], expected_members: ['a'], receipt_ledger: root, cell: 'test' } }, deps: { root: join(root, 'run') },
    });
    expect(result.path).toEqual(['aggregate', 'receipt', 'needs-human']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('receipt refuses duplicate or unexpected expected member identities', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-identities-'));
  try {
    const parts = [
      { part: 'a', units: ['u1'], outcome: 'done', files: ['a'], base: null, evidence: ['proof-a'], host: 'host-1' },
      { part: 'b', units: ['u2'], outcome: 'done', files: ['b'], base: null, evidence: ['proof-b'], host: 'host-2' },
    ];
    for (const [name, expected] of [['duplicate', ['a', 'a']], ['unexpected', ['a']]] as const) {
      const ledger = join(root, `${name}.jsonl`);
      const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
        quiet: true, input: { ask: 'test', context: { parts, units: ['u1', 'u2'], expected_members: expected, receipt_ledger: ledger, cell: 'test' } }, deps: { root: join(root, name) },
      });
      expect(result.path).toEqual(['aggregate', 'needs-human']);
      expect(() => readFileSync(ledger, 'utf8')).toThrow();
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('receipt preserves multi-host evidence and refuses a missing expected member', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-merge-'));
  try {
    const parts = [
      { part: 'a', units: ['u1'], outcome: 'done', files: ['a'], base: null, evidence: ['proof-a'], host: 'host-1' },
      { part: 'b', units: ['u2'], outcome: 'done', files: ['b'], base: null, evidence: ['proof-b'], host: 'host-2' },
    ];
    for (const expected of [['a', 'b'], ['a', 'b', 'c']]) {
      const ledger = join(root, `${expected.length}.jsonl`);
      const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
        quiet: true, input: { ask: 'test', context: { parts, units: ['u1', 'u2'], expected_members: expected, receipt_ledger: ledger, cell: 'test' } }, deps: { root: join(root, `run-${expected.length}`) },
      });
      if (expected.length === 2) {
        expect(result.path).toEqual(['aggregate', 'receipt', 'done']);
        expect(JSON.parse(readFileSync(ledger, 'utf8')).details.aggregate.members).toEqual([
          { part: 'a', evidence: ['proof-a'], host: 'host-1' },
          { part: 'b', evidence: ['proof-b'], host: 'host-2' },
        ]);
      } else {
        expect(result.path).toEqual(['aggregate', 'needs-human']);
        expect(() => readFileSync(ledger, 'utf8')).toThrow();
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('receipt refuses a failed member even when identities and evidence match', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-failed-member-'));
  try {
    const ledger = join(root, 'receipt.jsonl');
    const parts = [{ part: 'a', units: ['u'], outcome: 'failed', files: ['a'], base: null, evidence: ['proof'], host: 'host-1' }];
    const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
      quiet: true, input: { ask: 'test', context: { parts, units: ['u'], expected_members: ['a'], receipt_ledger: ledger, cell: 'test' } }, deps: { root },
    });
    expect(result.path).toEqual(['aggregate', 'needs-human']);
    expect(() => readFileSync(ledger, 'utf8')).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('aggregate node exposes parseable output on the real graph path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-node-output-'));
  try {
    const parts = [{ part: 'a', units: ['u'], outcome: 'done', files: ['a'], base: null, evidence: ['proof'] }];
    const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
      quiet: true, input: { ask: 'test', context: { parts, units: ['u'], expected_members: ['a'], receipt_ledger: join(root, 'receipt.jsonl'), cell: 'test' } }, deps: { root },
    });
    const output = result.nodes.find(node => node.nodeId === 'aggregate')?.output;
    expect(typeof output).toBe('string');
    if (typeof output !== 'string') throw new Error('Aggregate output is not a string');
    expect(JSON.parse(output).result.outcome).toBe('done');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('member linking independently rejects malformed expected members', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-legacy-check-'));
  try {
    const parts = [{ part: 'a', units: ['u'], outcome: 'done', files: ['a'], base: null, evidence: ['proof'] }];
    const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
      quiet: true,
      input: { ask: 'test', context: { parts, units: ['u'], expected_members: 42, receipt_ledger: join(root, 'receipt.jsonl'), cell: 'test' } },
      deps: { root },
    });
    const aggregateNode = result.nodes.find(node => node.nodeId === 'aggregate');
    const output = typeof aggregateNode?.output === 'string' ? JSON.parse(aggregateNode.output) : null;
    expect(result.path).toEqual(['aggregate', 'needs-human']);
    expect(output?.result?.checks?.find((check: { check: string }) => check.check === 'members-linked')).toMatchObject({ ok: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
