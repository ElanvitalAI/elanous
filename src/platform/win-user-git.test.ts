import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { bundledGitPolicy } from './default-shell.js';
import { ensureWinUserGit, type WinUserGitDeps } from './win-user-git.js';

const LOCAL = 'C:\\Users\\kd\\AppData\\Local';
const ROOT = `${LOCAL}\\Elanous\\git`;
const CMD = `${ROOT}\\cmd`;
const BUNDLED = 'C:\\Users\\kd\\AppData\\Local\\Programs\\Elanous\\resources\\mingit';

/** A fake Windows profile: files is the set of existing files; moves/copies keep it honest. */
function world(over: Partial<WinUserGitDeps> & { files?: string[]; pathHas?: string[] } = {}) {
  const files = new Set(over.files ?? []);
  const userPath: string[] = [];
  const log: string[] = [];
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', LOCALAPPDATA: LOCAL, SystemRoot: 'C:\\Windows', PATH: ['C:\\Windows\\System32', ...(over.pathHas ?? [])].join(';') };
  const deps: WinUserGitDeps = {
    env, bundledRoot: null,
    exists: p => files.has(p),
    smoke: exe => files.has(exe),
    mkdir: () => {},
    copyDir: (from, to) => { log.push(`copy ${from}`); for (const f of [...files]) if (f.startsWith(from + '\\')) files.add(to + f.slice(from.length)); },
    move: (from, to) => { log.push(`move ${from}`); for (const f of [...files]) if (f.startsWith(from + '\\')) { files.delete(f); files.add(to + f.slice(from.length)); } },
    remove: p => { for (const f of [...files]) if (f === p || f.startsWith(p + '\\')) files.delete(f); },
    writeFile: () => {},
    extract: (_archive, into) => { files.add(`${into}\\cmd\\git.exe`); return true; },
    ensurePath: dir => { userPath.push(dir); return { ok: true }; },
    ...over,
  };
  return { deps, files, userPath, log, env };
}
const goodZip = () => {
  const bytes = new TextEncoder().encode('mingit');
  return { bytes, sha: createHash('sha256').update(bytes).digest('hex') };
};

test('a Git already on PATH is left alone (no copy · no PATH write)', async () => {
  const w = world({ files: ['C:\\Program Files\\Git\\cmd\\git.exe'], pathHas: ['C:\\Program Files\\Git\\cmd'] });
  expect(await ensureWinUserGit(w.deps)).toMatchObject({ ok: true, action: 'present', source: 'system' });
  expect(w.userPath).toEqual([]);
  expect(w.log).toEqual([]);
});

test('the app bundled MinGit on the desktop PATH does not count as the person\'s Git', async () => {
  const w = world({ bundledRoot: BUNDLED, files: [`${BUNDLED}\\cmd\\git.exe`], pathHas: [`${BUNDLED}\\cmd`] });
  const r = await ensureWinUserGit(w.deps);
  expect(r).toMatchObject({ ok: true, action: 'installed', source: 'bundled', gitDir: CMD });
  expect(w.userPath).toEqual([CMD]);
  expect(w.files.has(`${ROOT}\\cmd\\git.exe`)).toBe(true);
  expect(w.env.PATH?.split(';')[0]).toBe(CMD);
});

test('no bundle: the pinned archive is downloaded; a failed download is retried once, then extracted and published', async () => {
  const { bytes, sha } = goodZip();
  let calls = 0;
  const w = world({
    pin: { url: 'https://example.test/MinGit.zip', sha256: sha },
    fetchArchive: async () => { calls += 1; if (calls === 1) throw new Error('reset'); return new Response(bytes); },
  });
  expect(await ensureWinUserGit(w.deps)).toMatchObject({ ok: true, action: 'installed', source: 'download', gitDir: CMD });
  expect(calls).toBe(2);
  expect(w.userPath).toEqual([CMD]);
});

test('an archive that does not match the pin is never extracted (policy pin is a real SHA-256)', async () => {
  expect(bundledGitPolicy().sha256).toMatch(/^[a-f0-9]{64}$/);
  const extracted: string[] = [];
  const w = world({ fetchArchive: async () => new Response('tampered'), extract: (a) => { extracted.push(a); return true; } });
  expect(await ensureWinUserGit(w.deps)).toEqual({ ok: false, action: 'failed', detail: 'MinGit SHA-256 mismatch' });
  expect(extracted).toEqual([]);
});

test('both attempts fail → failed with the last reason and no half copy left', async () => {
  const w = world({ fetchArchive: async () => new Response('down', { status: 503 }) });
  expect(await ensureWinUserGit(w.deps)).toEqual({ ok: false, action: 'failed', detail: 'MinGit download failed' });
  expect([...w.files]).toEqual([]);
  expect(w.userPath).toEqual([]);
});

test('a bundled copy whose git does not answer falls back to the download', async () => {
  const fetches: string[] = [];
  const w = world({ bundledRoot: BUNDLED, files: [`${BUNDLED}\\cmd\\git.exe`], fetchArchive: async u => { fetches.push(u); return new Response('bad', { status: 404 }); } });
  w.deps.smoke = () => false;
  const r = await ensureWinUserGit(w.deps);
  expect(fetches.length).toBe(2);
  expect(r.ok).toBe(false);
});

test('a user PATH that cannot be written is a failure, not a silent success', async () => {
  const w = world({ files: [`${ROOT}\\cmd\\git.exe`], ensurePath: () => ({ ok: false, error: 'could not write user PATH' }) });
  expect(await ensureWinUserGit(w.deps)).toMatchObject({ ok: false, action: 'failed', detail: 'Cannot update user PATH: could not write user PATH' });
});

const held = (code: string) => Object.assign(new Error(`${code}: rename`), { code });

test('a folder Windows still holds after git ran is renamed as soon as it is free', async () => {
  const w = world({ bundledRoot: BUNDLED, files: [`${BUNDLED}\\cmd\\git.exe`] });
  const move = w.deps.move!;
  let refused = 0;
  let waited = 0;
  const r = await ensureWinUserGit({ ...w.deps,
    move: (from, to) => { if (refused < 12) { refused += 1; throw held('EPERM'); } move(from, to); },
    wait: async ms => { waited += ms; } });
  expect(r).toMatchObject({ ok: true, action: 'installed', source: 'bundled', gitDir: CMD });
  expect(waited).toBe(3_000);
  expect(w.files.has(`${ROOT}\\cmd\\git.exe`)).toBe(true);
});

test('a rename that never works ends, says why, and any other error is not retried', async () => {
  const { bytes, sha } = goodZip();
  for (const [code, perAttempt] of [['EPERM', 59], ['ENOSPC', 0]] as const) {
    let waits = 0;
    const w = world({ pin: { url: 'https://example.test/MinGit.zip', sha256: sha }, fetchArchive: async () => new Response(bytes),
      move: () => { throw held(code); }, wait: async () => { waits += 1; } });
    expect(await ensureWinUserGit(w.deps)).toMatchObject({ ok: false, detail: `MinGit download or installation failed (${code})` });
    expect(waits).toBe(perAttempt * 2);
  }
});

test('a stage folder that cannot be removed gives a reason instead of throwing', async () => {
  const w = world({ remove: () => { throw held('EPERM'); } });
  expect(await ensureWinUserGit(w.deps)).toMatchObject({ ok: false, detail: 'MinGit download or installation failed (EPERM)' });
});
