import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectionStore } from './connection-store.js';

test('observed losses survive a new reader and broken state is never treated as missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'device-connection-')), id = 'aabbccddeeff';
  try {
    const first = connectionStore(root), next = connectionStore(root);
    expect(next.get(id)).toBeUndefined();
    expect(first.ensureAway(id, '2026-01-02T00:00:00.000Z')).toEqual({ at: '2026-01-02T00:00:00.000Z', told: true, baseline: true });
    expect(next.ensureAway(id, '2026-01-03T00:00:00.000Z').at).toBe('2026-01-02T00:00:00.000Z');
    first.set(id, { at: '2026-01-01T00:00:00.000Z', told: false });
    expect(next.ensureAway(id, '2026-01-04T00:00:00.000Z')).toEqual({ at: '2026-01-01T00:00:00.000Z', told: false });
    expect(next.get(id)).toEqual({ at: '2026-01-01T00:00:00.000Z', told: false });
    next.set(id, { at: '2026-01-01T00:00:00.000Z', told: true });
    expect(first.get(id)?.told).toBe(true);
    writeFileSync(join(root, 'device-connections', `${id}.json`), '{');
    expect(() => first.get(id)).toThrow();
    first.clear(id); expect(next.get(id)).toBeUndefined();
    expect(() => first.get('../other')).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The stored timestamp may be absent; toContain still fails at runtime in that case.
const timestampExpect = expect as ((actual: string[]) => ReturnType<typeof expect<Array<string | undefined>>>) & typeof expect;

test('missing timestamps do not match recorded observations', () => {
  expect(() => timestampExpect(['2026-01-01T00:00:00.000Z']).toContain(undefined)).toThrow();
});

test('two processes record one first observation without overwriting it', async () => {
  const expect = timestampExpect;
  const root = mkdtempSync(join(tmpdir(), 'device-connection-race-')), id = 'aabbccddeeff';
  try {
    const script = `import { connectionStore } from ${JSON.stringify(import.meta.resolve('./connection-store.ts'))}; console.log(JSON.stringify(connectionStore(process.argv[1]).ensureAway(${JSON.stringify(id)}, process.argv[2])));`;
    const run = (at: string) => Bun.spawn([process.execPath, '-e', script, root, at], { stdout: 'pipe', stderr: 'pipe' });
    const a = run('2026-01-01T00:00:00.000Z'), b = run('2026-01-02T00:00:00.000Z');
    const [aText, bText, aCode, bCode] = await Promise.all([new Response(a.stdout).text(), new Response(b.stdout).text(), a.exited, b.exited]);
    expect([aCode, bCode]).toEqual([0, 0]);
    expect(JSON.parse(aText)).toEqual(JSON.parse(bText));
    expect(['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z']).toContain(connectionStore(root).get(id)?.at);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
