import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { lintSimPackOwners } from '../pack-loader.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('the direct Terra seat proof has a unique scene ID across worlds', () => {
  const shard = join(packRoot, 'packs/ops/class-codex-402-maxtokens.yaml');
  expect(lintSimPackOwners(packRoot, new Set([shard]))).toEqual([]);
}, 30_000); // Owner lint loads every world, even when checking a single shard.

test('redeemed Terra seat caps both Codex requests and rejects the uncapped control', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'class-codex-402-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops', seed: 1, engine: 'graph', only: 'CLASS-CODEX-DIRECT-TERRA-RESERVATION', runDir, packRoot,
      expectFile: join(packRoot, 'expect/ops/class-codex-402-maxtokens.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: 'CLASS-CODEX-DIRECT-TERRA-RESERVATION', verdict: 'pass' })]);
    const events = readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { kind: string; data: Record<string, unknown> });
    expect(events.filter(e => e.kind === 'class.reservation').map(e => [e.data.model, e.data.limit])).toEqual([
      ['openai/gpt-6.1-terra', 16384],
      ['openai/gpt-6.1-terra', 16384],
      ['openai/gpt-6.1-terra', 65536],
    ]);
    expect(events.filter(e => e.kind === 'class.control').map(e => e.data.status)).toEqual([402]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
