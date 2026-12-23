import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readNexusMemoryFact, removeNexusMemoryFact, writeNexusMemoryFact } from './memory-fact.js';

test('publishes fresh process RSS and heap and rejects stale or malformed facts', () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-memory-'));
  try {
    writeNexusMemoryFact(root, new Date(Date.now() - 1000).toISOString());
    const fact = readNexusMemoryFact(root, new Date());
    expect(fact?.pid).toBe(process.pid);
    expect(Boolean(fact!.rssBytes)).toBe(true);
    expect(Boolean(fact!.heapUsedBytes)).toBe(true);
    expect(readNexusMemoryFact(root, new Date(Date.now() + 121_000))).toBeNull();
    writeFileSync(join(root, 'memory-fact.json'), '{}');
    expect(readNexusMemoryFact(root, new Date())).toBeNull();
    removeNexusMemoryFact(root);
    expect(readNexusMemoryFact(root, new Date())).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
