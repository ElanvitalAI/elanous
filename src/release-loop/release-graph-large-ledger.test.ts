// REL-LOOP-STABLE FU: exercise a large journal without running the release graph or external commands.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRun, readLedger } from './release-graph-exec.js';

const version = '0.3.40';
const now = new Date('2026-11-29T00:00:00.000Z');
const clock = { rehearsalAt: '2026-11-29T01:00:00.000Z', cutAt: '2026-11-29T02:00:00.000Z', publishAt: '2026-11-29T03:00:00.000Z' };

test('large release journal preserves all events and projects creation exactly once without mutating it', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-large-ledger-'));
  try {
    createRun(root, { version, quick: true, clock }, now);
    const path = join(root, 'release-graph', version, 'ledger.jsonl');
    const createdLine = readFileSync(path, 'utf8').trim();
    const count = 20_000;
    const lines = Array.from({ length: count }, (_, i) => JSON.stringify({
      at: now.toISOString(), kind: 'large-test-event', index: i, evidence: `event-${i}-` + 'x'.repeat(256),
    }));
    // A crash between state publication and journal append leaves creation missing.
    const journal = `${lines.join('\n')}\n`;
    writeFileSync(path, journal);
    const recovered = readLedger(root, version);
    expect(recovered).toHaveLength(count + 1);
    expect(recovered[0].kind).toBe('created');
    expect(recovered.slice(1)).toEqual(lines.map(line => JSON.parse(line)));
    expect(readFileSync(path, 'utf8')).toBe(journal);
    expect(readLedger(root, version)).toEqual(recovered);

    // When creation exists at the end of a large journal, never project a duplicate.
    writeFileSync(path, journal + createdLine + '\n');
    const present = readLedger(root, version);
    expect(present).toHaveLength(count + 1);
    expect(present.filter(row => row.kind === 'created')).toHaveLength(1);
    expect(present.slice(0, count)).toEqual(lines.map(line => JSON.parse(line)));
    expect(present[count]).toEqual(JSON.parse(createdLine));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
