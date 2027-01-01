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
    expect(events.slice(0, 6).map(event => event.kind).sort()).toEqual([
      'check', 'check', 'check', 'check', 'version-actuator', 'version-actuator',
    ]);
    expect(events.slice(6).map(event => event.kind)).toEqual(['versions-repaired', 'versions-before-repair']);
    expect(events.filter(event => event.kind === 'check').map(event => event.data.ok)).toEqual([true, true, true, true]);
    expect(events.filter(event => event.kind === 'version-actuator').map(event => event.data.status)).toEqual([0, 0]);
    expect(events[6]!.data.hosts).toEqual(['spot-aws-12260229-8eef9171', 'spot-aws-12260257-dd63043c']);
    expect(events[7]!.data.hosts).toEqual(['spot-aws-12260229-8eef9171', 'spot-aws-12260257-dd63043c']);
    expect(events[7]!.data.error).toContain('without --allow-downgrades');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
