// LAND-DECIDE-COST (12-07 08:3x 실측): the land tick spent 1,548 s of 2,562 s in decide against a 600 s budget — 67 lands deferred
// «tick budget spent» per tick. ps sampling of the tick: ~45 % JS · ~20 % `git diff --binary`/`patch-id` re-measuring the same
// heads every tick (identity memo died with the process) · ~13 % ssh re-reading the same remote focused raws. Edge scenes:
// identities survive the process (disk store) · a verified remote raw is mirrored locally · a swept raw is not asked again ·
// the train queue rides p0 lines first.
import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../git-fs/smart-run.js';
import { createReceiptIdentity, fileIdentityStore, parseReceiptIdentityPolicy } from '../kit/receipt-identity/index.js';
import { readFocused } from './receipt-evidence.js';
import { parseQueue } from './train/queue.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); roots.push(d); return d; };
const POLICY = parseReceiptIdentityPolicy(`
identity:
  key: patch-id
  whitespace_counts: true
  own_change_lines_equal: true
  main_ref: main
  shallow_deepen_days: 30
  disk_cache_max: 2
  carry: { review_clear: true, review_fail: true, waiver: true, pregate_green: true }
`);

function repo(): { git: GitRun; heads: string[] } {
  const dir = tmp('decide-cost-git-');
  const git = gitAt(dir);
  const run = (...a: string[]) => { const r = git(a); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  run('init', '-q', '-b', 'main'); run('config', 'user.name', 't'); run('config', 'user.email', 't@t'); run('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.ts'), 'a\n'); run('add', '-A'); run('commit', '-q', '-m', 'init');
  run('checkout', '-q', '-b', 'pr');
  const heads: string[] = [];
  for (const n of [1, 2, 3]) { writeFileSync(join(dir, 'a.ts'), `a${n}\n`); run('add', '-A'); run('commit', '-q', '-m', `pr ${n}`); heads.push(run('rev-parse', 'HEAD')); }
  return { git, heads };
}

test('a measured identity is read back by the next process without git diff / patch-id', () => {
  const { git, heads } = repo();
  const file = join(tmp('decide-cost-store-'), 'land-graph', 'receipt-identity-cache.jsonl');
  const first = createReceiptIdentity({ git, policy: () => POLICY, store: fileIdentityStore(file, () => POLICY.diskCacheMax) });
  const a = first.of(heads[0]!);
  expect(a.ok).toBe(true);
  // «next tick»: a new process — count the expensive calls
  const calls: string[] = [];
  const counted: GitRun = (args, o) => { calls.push(args[0]!); return git(args, o); };
  const second = createReceiptIdentity({ git: counted, policy: () => POLICY, store: fileIdentityStore(file, () => POLICY.diskCacheMax) });
  expect(second.of(heads[0]!)).toEqual(a);
  expect(calls.filter(c => c === 'diff' || c === 'patch-id')).toEqual([]);
});

test('the identity store compacts to the policy row count and is off without the knob', () => {
  const { git, heads } = repo();
  const file = join(tmp('decide-cost-store-'), 'cache.jsonl');
  const id = createReceiptIdentity({ git, policy: () => POLICY, store: fileIdentityStore(file, () => POLICY.diskCacheMax) });
  for (const h of heads) id.of(h);
  for (const h of heads) createReceiptIdentity({ git, policy: () => POLICY, store: fileIdentityStore(file, () => POLICY.diskCacheMax) }).of(h);
  expect(readFileSync(file, 'utf8').trim().split('\n').length).toBeLessThanOrEqual(2 * POLICY.diskCacheMax!);
  const off = join(tmp('decide-cost-store-'), 'off.jsonl');
  createReceiptIdentity({ git, policy: () => POLICY, store: fileIdentityStore(off, () => undefined) }).of(heads[0]!);
  expect(existsSync(off)).toBe(false);
});

test('a verified remote raw is mirrored next to the receipt and the next read never asks the host', () => {
  const dir = tmp('decide-cost-raw-');
  const raw = 'out\n 4 pass\n 0 fail\n';
  const focusedSha = createHash('sha256').update(raw).digest('hex');
  const r = { dir, head: 'a'.repeat(40), host: 'spot-x', focused: [], rawDir: '/tmp/res-1', focusedSha };
  let asked = 0;
  const remote = () => { asked++; return { ok: true, stdout: raw, missing: false }; };
  expect(readFocused(r, remote)).toEqual({ pass: 4, fail: 0 });
  expect(readFocused(r, remote)).toEqual({ pass: 4, fail: 0 });
  expect(asked).toBe(1);
});

test('a tampered remote raw is neither believed nor mirrored', () => {
  const dir = tmp('decide-cost-raw-');
  const focusedSha = createHash('sha256').update(' 4 pass\n 0 fail\n').digest('hex');
  expect(readFocused({ dir, head: 'a'.repeat(40), host: 'h', focused: [], rawDir: '/tmp/res-2', focusedSha },
    () => ({ ok: true, stdout: ' 9 pass\n 0 fail\n', missing: false }))).toBe('unreadable');
  expect(existsSync(join(dir, 'focused.raw'))).toBe(false);
});

test('a swept raw (RAW-MISSING) is remembered for that host ⊕ rawDir; a moved raw is asked again', () => {
  const dir = tmp('decide-cost-raw-');
  const r = { dir, head: 'a'.repeat(40), host: 'h', focused: [], rawDir: '/tmp/res-3', focusedSha: 'b'.repeat(64), focusedExit: 0 };
  let asked = 0;
  const remote = () => { asked++; return { ok: false, stdout: 'RAW-MISSING', missing: true }; };
  expect(readFocused(r, remote)).toEqual({ swept: true, exit: 0 });
  expect(readFocused(r, remote)).toEqual({ swept: true, exit: 0 });
  expect(asked).toBe(1);
  readFocused({ ...r, rawDir: '/tmp/res-4' }, remote);
  expect(asked).toBe(2);
  // a host that could not be reached is not «swept»
  const dir2 = tmp('decide-cost-raw-');
  expect(readFocused({ ...r, dir: dir2 }, () => ({ ok: false, stdout: '', missing: false }))).toBe('unreadable');
  expect(existsSync(join(dir2, 'focused.raw.swept'))).toBe(false);
});

test('LAND-DECIDE-HOT-PATH: a stale mirror (an earlier run under the same receipt dir) no longer costs a host read on every tick', () => {
  const dir = tmp('decide-cost-raw-');
  const raw = 'out\n 4 pass\n 0 fail\n';
  const focusedSha = createHash('sha256').update(raw).digest('hex');
  writeFileSync(join(dir, 'focused.raw'), 'earlier run\n 9 pass\n 0 fail\n');
  const r = { dir, head: 'a'.repeat(40), host: 'h', focused: [], rawDir: '/tmp/res-5', focusedSha };
  let asked = 0;
  const remote = () => { asked++; return { ok: true, stdout: raw, missing: false }; };
  expect(readFocused(r, remote)).toEqual({ pass: 4, fail: 0 });
  expect(readFocused(r, remote)).toEqual({ pass: 4, fail: 0 });
  expect(asked).toBe(1);
  // the stale copy is left as it was; the verified raw sits beside it and still verifies on read
  expect(readFileSync(join(dir, 'focused.raw'), 'utf8')).toBe('earlier run\n 9 pass\n 0 fail\n');
  expect(readFileSync(join(dir, 'focused.raw.verified'), 'utf8')).toBe(raw);
  writeFileSync(join(dir, 'focused.raw.verified'), ' 7 pass\n 0 fail\n'); // a tampered mirror is not believed
  expect(readFocused(r, remote)).toEqual({ pass: 4, fail: 0 });
  expect(asked).toBe(2);
});

test('LAND-DECIDE-HOT-PATH: RAW-MISSING under a stale copy is remembered — the same «unreadable», one host read', () => {
  const dir = tmp('decide-cost-raw-');
  writeFileSync(join(dir, 'focused.raw'), 'earlier run\n 9 pass\n 0 fail\n');
  const r = { dir, head: 'a'.repeat(40), host: 'h', focused: [], rawDir: '/tmp/res-6', focusedSha: 'b'.repeat(64), focusedExit: 0 };
  let asked = 0;
  const remote = () => { asked++; return { ok: false, stdout: 'RAW-MISSING', missing: true }; };
  expect(readFocused(r, remote)).toBe('unreadable');
  expect(readFocused(r, remote)).toBe('unreadable');
  expect(asked).toBe(1);
  // without the stale copy the same mark answers «swept» (unchanged rule)
  rmSync(join(dir, 'focused.raw'));
  expect(readFocused(r, remote)).toEqual({ swept: true, exit: 0 });
  expect(asked).toBe(1);
});

test('train queue: p0 lines ride first (file order inside each class) · a PR listed twice keeps its p0 line', () => {
  const q = parseQueue(['43408|unparked: backoff over (was: HOLD)', '43176|p1', '43402|p0', '43176|p0 key', '43325|p1', 'junk', '43617|p0'].join('\n'));
  expect(q.map(x => `${x.pr}|${x.note}`)).toEqual(['43402|p0', '43176|p0 key', '43617|p0', '43408|unparked: backoff over (was: HOLD)', '43325|p1']);
  expect(parseQueue('1|p1\n1|p2\n').map(x => x.note)).toEqual(['p1']);
});
