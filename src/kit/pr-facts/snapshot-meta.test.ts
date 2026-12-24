import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readLandTickSnapshot } from '../../cli/land-graph-cli.js';
import { snapshotPath } from '../gh-governor/open-pr-snapshot.js';
import { fileDeskStore } from '../gate-desk/index.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { collectLocalFacts } from './local-batch.js';
import { signingCache } from './sign-cache.js';
import { preserveSnapshotMeta } from './snapshot-meta.js';
import type { CollectorDeps } from '../../judge-butler/collector.js';

const head = 'a'.repeat(40), moved = 'b'.repeat(40);
const row = { number: 42, headRefOid: head, headRefName: 'feature', baseRefName: 'main', title: 'Cell C', body: '칸: C',
  labels: [{ name: 'ready' }], files: [{ path: 'src/a.ts' }], changedFiles: 1 };

test('an older open-list copy does not replace merged metadata at the same head', () => {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-merged-'));
  try {
    preserveSnapshotMeta(root, [row]);
    const file = join(butlerHome(root), 'pr-meta.json');
    const merged = { ...JSON.parse(readFileSync(file, 'utf8'))['42'], state: 'MERGED', body: '칸: C · D' };
    writeFileSync(file, JSON.stringify({ 42: merged }));
    preserveSnapshotMeta(root, [row]);
    expect(JSON.parse(readFileSync(file, 'utf8'))['42']).toEqual(merged);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an open PR whose text was corrected at the same head is read as corrected', () => {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-order-'));
  try {
    preserveSnapshotMeta(root, [row]);
    preserveSnapshotMeta(root, [{ ...row, body: '칸: C · D' }]);
    expect(JSON.parse(readFileSync(join(butlerHome(root), 'pr-meta.json'), 'utf8'))['42'].body).toBe('칸: C · D');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function world(ref: string) {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-signing-'));
  const metaFile = join(butlerHome(root), 'pr-meta.json');
  preserveSnapshotMeta(root, [row]);
  const store = fileDeskStore(join(root, 'gate-desk'));
  const cache = signingCache(root, () => 'land', () => {}, { epoch: () => 'rules', inactiveRefreshTicks: 10 });
  const sources: CollectorDeps = { merged: new Map([[42, 'c'.repeat(40)], [43, 'd'.repeat(40)]]), landedHead: () => null, mergedHead: () => head,
    cacheDir: butlerHome(root), prMeta: () => { throw Error('GitHub rejected'); }, receipt: (_pr, h) => ({ head: h, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 } }), security: () => [] };
  let calls = 0;
  // 출처: #51566 테스트 픽스처 수집 제한
  const run = () => collectLocalFacts({ store, open: () => ({ cache, sources }), metaFile, repo: root, budgetMs: 30_000, restMax: 10,
    merged: () => { calls++; return { rows: new Map(), refused: true }; },
    mirror: () => ({ head: () => ref, ownChange: () => '', delta: () => null, paths: () => null }) }, [42, 43]);
  return { root, metaFile, cache, sources, run, calls: () => calls };
}

test('snapshot metadata survives and a judge pass publishes signing facts with GitHub refusing', () => {
  const w = world(head);
  try {
    const saved = JSON.parse(readFileSync(w.metaFile, 'utf8'))['42'];
    expect(saved).toMatchObject({ head, title: 'Cell C', body: '칸: C', headRef: 'feature', labels: ['ready'], files: ['src/a.ts'] });
    const stats = w.run();
    expect(stats.published).toBe(1);
    expect(stats.refused).toBe(true);
    expect(w.calls()).toBe(1);
    expect(w.cache.cached(42, w.sources)?.files).toEqual(['src/a.ts']);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('a different landed pull ref prevents snapshot facts from being published even when GitHub refuses', () => {
  const w = world(moved);
  try {
    const stats = w.run();
    expect(stats.published).toBe(0);
    expect(stats.refused).toBe(true);
    // 출처: #51566 GitHub 거부 시 merged fallback 호출 확인
    expect(w.calls()).toBeGreaterThan(0);
    expect(w.cache.cached(42, w.sources)).toBeUndefined();
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});


test('the actual cached landing inventory preserves the shared snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-inventory-meta-'));
  try {
    const target = { slug: 'test/example', root: null };
    const file = snapshotPath(root, target);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ v: 1, slug: target.slug, fetchedAt: Date.now(), prs: [row] }));
    const inventory = readLandTickSnapshot(root, {}, target, { cachedOnly: true });
    expect(inventory.prs.map(p => p.number)).toEqual([42]);
    expect(JSON.parse(readFileSync(join(butlerHome(root), 'pr-meta.json'), 'utf8'))['42']).toMatchObject({ head, title: row.title, body: row.body, labels: ['ready'], files: ['src/a.ts'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a reader does not wait for the copy: no lock when nothing is new, a short one when the lock is busy, and the next reader brings the rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-busy-')), file = join(butlerHome(root), 'pr-meta.json');
  const heads = () => Object.fromEntries(Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, { head: string }>).map(([n, r]) => [n, r.head]));
  let waits = 0; const sleep = spyOn(Bun, 'sleepSync').mockImplementation(() => { waits++; });
  try {
    preserveSnapshotMeta(root, [row]);
    const busy = join(root, 'gate-desk/locks/sign-cache.lock');
    writeFileSync(busy, JSON.stringify({ pid: 1, at: Date.now() }));
    preserveSnapshotMeta(root, [row]);
    expect(waits).toBe(0);
    expect(() => preserveSnapshotMeta(root, [row, { ...row, number: 43 }])).toThrow('lock sign-cache busy');
    expect(waits).toBe(41);   // 출처: snapshot-meta.ts, one look and 40 more; every wait is 5 ms
    expect(heads()).toEqual({ 42: head });
    rmSync(busy);
    preserveSnapshotMeta(root, [{ ...row, headRefOid: moved }, { ...row, number: 43 }]);
    expect(heads()).toEqual({ 42: moved, 43: head });
  } finally { sleep.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});
