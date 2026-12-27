import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-spot-stuck-versions-unknown-178845-proof.js';

test('both reported machines pass versions with the repair and fail without it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-versions-proof-'));
  const events: Array<{ kind: string; data: any }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot: root,
      readProduct: (path: string) => readFileSync(path, 'utf8'),
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.map(event => event.kind)).toEqual(['versions-repaired', 'versions-before-repair']);
    expect(events[0]!.data.hosts).toHaveLength(2);
    expect(events[1]!.data.hosts).toEqual(events[0]!.data.hosts);
    expect(events[1]!.data.error).toContain('without --allow-downgrades');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
