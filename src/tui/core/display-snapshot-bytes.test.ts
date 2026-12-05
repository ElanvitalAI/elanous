// ELN-TUI-TYPING-LATENCY — the snapshot file assembled from cached row strings is byte-identical to JSON.stringify(body).
import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SerializedMessage } from '../../session/index.js';
import { writeDisplaySnapshot } from './display-snapshot.js';

function findFile(dir: string): string {
  for (const name of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (name.isFile()) return join(name.parentPath, name.name);
  }
  throw new Error('no snapshot file');
}

test('snapshot bytes equal JSON.stringify of { v, sessionId, savedAt, entries }', () => {
  const root = mkdtempSync(join(tmpdir(), 'snap-bytes-'));
  try {
    const stored = [
      { role: 'user', content: 'a "quoted" 한글', ts: '2026-12-05T00:00:00.000Z' },
      { role: 'assistant', content: 'b', ts: '2026-12-05T00:00:01.000Z' },
    ] as SerializedMessage[];
    const shown = [{ role: 'assistant', content: 'summary', ts: '2026-12-05T00:00:02.000Z' } as SerializedMessage, stored[1]!];
    const at = new Date('2026-12-05T05:00:00.000Z');
    expect(writeDisplaySnapshot('s1', shown, stored, root, () => at)).toBe('written');
    const text = readFileSync(findFile(root), 'utf8');
    const body = JSON.parse(text) as { entries: unknown[] };
    expect(text).toBe(JSON.stringify({ v: 1, sessionId: 's1', savedAt: '2026-12-05T05:00:00.000Z', entries: body.entries }));
    expect(body.entries.length).toBe(2);
    expect(body.entries[0]).toEqual({ row: { role: 'assistant', content: 'summary', ts: '2026-12-05T00:00:02.000Z' } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
