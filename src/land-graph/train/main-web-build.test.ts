import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson } from '../../kit/homeostasis/ledger.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { checkMainWebBuild, firstBadSearch, webBuildPath, type WebBuildIo, type WebBuildRow } from './main-web-build.js';

const HASH_LENGTH = 40, FIRST_SEARCH = 2, BAD_PR = 57639, RED = 1; // not-policy: fixture hashes, PR and exit code
const sha = (part: string) => part.repeat(HASH_LENGTH);
const at = new Date('2026-12-26T01:11:00Z');

test('the first failed web build is found by bounded serial builds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'web-bisect-'));
  const good = sha('a'), passing = sha('b'), first = sha('c'), tip = sha('d'), built: string[] = [];
  const commits = [passing, first, tip].map((commit, index) => ({ commit, title: index === 1 ? `shared (#${BAD_PR})` : 'landing' }));
  const io: WebBuildIo = { clock: () => at, changed: () => ['src/shared.ts'], reaches: () => true, commits: () => commits,
    build: async commit => { built.push(commit); return { rc: commit === good || commit === passing ? 0 : RED, out: 'broken import' }; } };
  try {
    expect(await checkMainWebBuild(root, good, io)).toBe('green');
    expect(await checkMainWebBuild(root, tip, io)).toBe('red');
    await firstBadSearch();
    expect(readJson<WebBuildRow>(webBuildPath(root))).toMatchObject({ ok: false, broken: { after: good }, first: { commit: first, pr: BAD_PR } });
    expect(built.slice(FIRST_SEARCH).length).toBeLessThanOrEqual(commits.length);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unmeasured midpoint keeps the known interval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'web-range-'));
  const good = sha('e'), middle = sha('f'), tip = sha('9');
  const io: WebBuildIo = { clock: () => at, changed: () => ['src/shared.ts'], reaches: () => true,
    commits: () => [{ commit: middle, title: 'unknown' }, { commit: tip, title: 'bad' }],
    build: async commit => commit === middle ? undefined : { rc: commit === good ? 0 : RED, out: 'failure' } };
  try {
    await checkMainWebBuild(root, good, io); await checkMainWebBuild(root, tip, io); await firstBadSearch();
    expect(readJson<WebBuildRow>(webBuildPath(root))).toMatchObject({ between: { good, bad: tip } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the build of a repair does not wait for the search, and the search does not overwrite its green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'web-repair-'));
  const good = sha('1'), middle = sha('2'), tip = sha('3'), repair = sha('4');
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const io: WebBuildIo = { clock: () => at, changed: () => ['apps/pwa/src/page.ts'], commits: () => [{ commit: middle, title: 'a' }, { commit: tip, title: 'b' }],
    build: async commit => { if (commit === middle) await held; return { rc: commit === good || commit === repair ? 0 : RED, out: 'broken' }; } };
  try {
    await checkMainWebBuild(root, good, io);
    expect(await checkMainWebBuild(root, tip, io)).toBe('red');
    expect(await checkMainWebBuild(root, repair, io)).toBe('green');
    release(); await firstBadSearch();
    expect(readJson<WebBuildRow>(webBuildPath(root))).toMatchObject({ commit: repair, ok: true });
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

test('shared source that lets the screen reach no new file waits its turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'web-turn-'));
  let reaches: boolean | null = false;
  const io: WebBuildIo = { clock: () => at, changed: () => ['src/shared.ts'], reaches: () => reaches, build: async () => ({ rc: 0, out: '' }) };
  try {
    await checkMainWebBuild(root, sha('a'), io);
    expect(await checkMainWebBuild(root, sha('b'), io)).toBe('skipped');
    reaches = null; expect(await checkMainWebBuild(root, sha('b'), io)).toBe('skipped');
    reaches = true; expect(await checkMainWebBuild(root, sha('b'), io)).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no server answers for desktop build: after 30 minutes with changed product files OP is told once and old row stays', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-unmeasured-'));
  let now = Date.parse('2026-12-31T02:53:00Z');
  const prior: WebBuildRow = { commit: sha('a'), at: '2026-12-31T02:00:00Z', ok: true };
  const io: WebBuildIo = { clock: () => new Date(now), changed: () => ['apps/desktop/src/main.ts'], build: async () => undefined };
  try {
    await checkMainWebBuild(root, sha('a'), { ...io, build: async () => ({ rc: 0, out: 'DESKTOP_BUILD rc=0' }) }, 'desktop');
    writeFileSync(webBuildPath(root, 'desktop'), JSON.stringify(prior));
    expect(await checkMainWebBuild(root, sha('b'), io, 'desktop')).toBe('unmeasured');
    now += 15 * 60_000;
    expect(await checkMainWebBuild(root, sha('b'), io, 'desktop')).toBe('unmeasured');
    now += 20 * 60_000; // 35 min total (> 30 min)
    expect(await checkMainWebBuild(root, sha('b'), io, 'desktop')).toBe('unmeasured');
    now += 15 * 60_000; // 50 min total: must still be said only once
    expect(await checkMainWebBuild(root, sha('b'), io, 'desktop')).toBe('unmeasured');
    expect(readJson<WebBuildRow>(webBuildPath(root, 'desktop'))).toEqual(prior);
    const mail = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const alerts = mail.list('OP', 0, 10).filter(m => m.body.includes('desktop build'));
      expect(alerts).toHaveLength(1);
    } finally { mail.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
