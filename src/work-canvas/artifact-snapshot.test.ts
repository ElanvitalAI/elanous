// DESKTOP-HTML-WIDGET-INLINE-RENDER — the daemon's snapshot of an HTML artifact: one draw per file version · failures leave nothing.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactSnapshot, chromeDrawer, NO_NETWORK_ARGS, parseSnapshotPolicy, snapshotPolicy } from './artifact-snapshot.js';

// 출처: #44387 — fixture policy for the drawer under test (any small values), not a bound
const POLICY = { widthPx: 800, heightPx: 600, settleMs: 10, timeoutMs: 1000, cacheDir: 'snapshots', cacheMaxFiles: 3 };

test('the policy file parses · a cache_dir that is not one plain folder throws', () => {
  expect(snapshotPolicy().cacheDir).toBe('snapshots');
  expect(() => parseSnapshotPolicy('version: 1\nsnapshot: { width_px: 1, height_px: 1, settle_ms: 1, timeout_ms: 1, cache_dir: ../x, cache_max_files: 1 }')).toThrow();
});

test('drawn once per file version · a changed file is drawn again · a failed draw leaves no file · a missing file → null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  try {
    const file = join(dir, 'r.html');
    writeFileSync(file, '<p>a</p>');
    let draws = 0;
    const draw = async (_f: string, out: string) => { draws += 1; writeFileSync(out, 'png'); return true; };
    const a = await artifactSnapshot(file, dir, { policy: POLICY, draw });
    const b = await artifactSnapshot(file, dir, { policy: POLICY, draw });
    expect(a).toBe(b);
    expect(draws).toBe(1);
    writeFileSync(file, '<p>bb</p>');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const c = await artifactSnapshot(file, dir, { policy: POLICY, draw });
    expect(c).not.toBe(a);
    expect(draws).toBe(2);
    const file2 = join(dir, 's.html');
    writeFileSync(file2, '<p>s</p>');
    expect(await artifactSnapshot(file2, dir, { policy: POLICY, draw: async (_f, out) => { writeFileSync(out, 'half'); return false; } })).toBeNull();
    expect(readdirSync(join(dir, 'snapshots')).filter((n) => n.includes('.tmp.'))).toEqual([]);
    expect(await artifactSnapshot(join(dir, 'missing.html'), dir, { policy: POLICY, draw })).toBeNull();
    expect(await chromeDrawer(null)(file, join(dir, 'x.png'), POLICY)).toBe(false);
    expect(existsSync(join(dir, 'x.png'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('review r2 ④ — concurrent requests for one version share one draw (no temp-file race) · each draw gets its own temp name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  try {
    const file = join(dir, 'r.html');
    writeFileSync(file, '<p>a</p>');
    const outs: string[] = [];
    const draw = async (_t: string, out: string) => { outs.push(out); await new Promise((r) => setTimeout(r, 20)); writeFileSync(out, 'png'); return true; };
    const got = await Promise.all([1, 2, 3, 4].map(() => artifactSnapshot(file, dir, { policy: POLICY, draw })));
    expect(new Set(got).size).toBe(1);
    expect(got[0]).not.toBeNull();
    expect(outs.length).toBe(1);
    expect(readdirSync(join(dir, 'snapshots')).filter((n) => n.includes('.tmp.'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('review r3 — the cache stays bounded: past cache_max_files pictures the oldest go, never the one just drawn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  try {
    const draw = async (_t: string, out: string) => { writeFileSync(out, 'png'); return true; };
    const got: string[] = [];
    for (let v = 0; v < 6; v++) {
      const file = join(dir, `r${v}.html`);
      writeFileSync(file, `<p>${v}</p>`);
      got.push((await artifactSnapshot(file, dir, { policy: POLICY, draw }))!);
      await new Promise((r) => setTimeout(r, 5));
    }
    const left = readdirSync(join(dir, 'snapshots')).filter((n) => n.endsWith('.png'));
    expect(left.length).toBe(POLICY.cacheMaxFiles);
    expect(existsSync(got.at(-1)!)).toBe(true);
    expect(existsSync(got[0]!)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('review r4 — the drawn report gets no network: Chrome runs behind a dead proxy (loopback too) with no name resolution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  try {
    const seen: string[][] = [];
    const run = (_cmd: string, args: readonly string[]) => {
      seen.push([...args]);
      const out = args.find((a) => a.startsWith('--screenshot='))!.slice('--screenshot='.length);
      writeFileSync(out, 'png');
      return { on: (e: string, l: (code?: number | null) => void) => { if (e === 'exit') setTimeout(() => l(0), 1); }, kill: () => true };
    };
    const file = join(dir, 'r.html');
    writeFileSync(file, '<p>a</p>');
    expect(await artifactSnapshot(file, dir, { policy: POLICY, draw: chromeDrawer('/fake/chrome', run) })).not.toBeNull();
    for (const a of NO_NETWORK_ARGS) expect(seen[0]).toContain(a);
    expect(seen[0]).toContain('--proxy-bypass-list=<-loopback>');
    expect(seen[0]!.at(-1)!.startsWith('file://')).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
