import { describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, symlink, utimes, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchQuickFiles, systemFileReader } from './files.js';

describe('quick file search', () => {
  test('only shared, visible, non-secret names, newest eight, without symlink escape', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quick-files-'));
    const shared = join(root, 'shared');
    try {
      await mkdir(shared);
      const files = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
        const path = join(shared, `report-${i}.txt`); await writeFile(path, 'content is not searched');
        await utimes(path, i + 1, i + 1); return path;
      }));
      const hidden = join(shared, '.report'); const secret = join(shared, 'report.key');
      const hiddenFolder = join(shared, '.private');
      const hiddenChild = join(hiddenFolder, 'report.txt');
      const outside = join(root, 'report-outside'); const link = join(shared, 'report-link');
      await mkdir(hiddenFolder);
      await Promise.all([writeFile(hidden, ''), writeFile(hiddenChild, ''), writeFile(secret, ''), writeFile(outside, '')]);
      await symlink(outside, link);
      const rows = await searchQuickFiles('report', { sharedFolders: [shared], reader: async (_, signal, roots) => { expect(signal.aborted).toBe(false); expect(roots).toEqual([shared]); return [...files, hidden, hiddenChild, secret, outside, link, files[9]!]; } });
      expect(rows.map(row => row.path)).toEqual(files.slice(2).reverse());
      expect(await searchQuickFiles('content', { sharedFolders: [shared], reader: async () => files })).toEqual([]);
      expect(await searchQuickFiles('report', { sharedFolders: [], reader: async () => files })).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  test('ordinary folders are not offered as files but application bundles are programs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quick-files-'));
    try {
      const folder = join(root, 'Pages folder');
      const app = join(root, 'Pages.app');
      await Promise.all([mkdir(folder), mkdir(app)]);
      const rows = await searchQuickFiles('Pages', { sharedFolders: [root], reader: async () => [folder, app] });
      expect(rows.map(row => row.path)).toEqual([app]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  test.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)('never offers another account’s file even under a shared root', async () => {
    const rows = await searchQuickFiles('passwd', { sharedFolders: ['/etc'], reader: async () => ['/etc/passwd'] });
    expect(rows).toEqual([]);
  });
  test('deadline aborts a stalled played reader', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quick-files-'));
    try {
      let signal: AbortSignal | undefined;
      const start = performance.now();
      const result = await searchQuickFiles('report', { sharedFolders: [root], reader: async (_, s) => { signal = s; return new Promise(() => {}); } });
      expect(result).toEqual([]); expect(signal?.aborted).toBe(true); expect(performance.now() - start).toBeLessThan(1000);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  test('platform adapters scope OS searches and encode untrusted input', async () => {
    const calls: { file: string; args: string[] }[] = [];
    const run = async (file: string, args: string[]) => { calls.push({ file, args }); return ['result']; };
    const signal = new AbortController().signal;
    const query = "x'; Write-Host bad; '";
    expect(await systemFileReader('darwin', run)(query, signal, ['/one', '/two'])).toEqual(['result', 'result']);
    expect(calls.map(c => c.args)).toEqual([['-onlyin', '/one', '-name', query], ['-onlyin', '/two', '-name', query]]);
    calls.length = 0;
    await systemFileReader('win32', run)(query, signal, ['C:\\Shared']);
    expect(calls[0]!.file).toMatch(/(?:powershell|pwsh)\.exe$/i);
    const script = Buffer.from(calls[0]!.args[3]!, 'base64').toString('utf16le');
    expect(script).not.toContain(query);
    expect(script).toContain("WHERE SCOPE='$uri'");
    expect(script).toContain('[IO.FileAttributes]::ReparsePoint');
    expect(script).toContain('GetOwner([Security.Principal.SecurityIdentifier])');
    expect(script).toContain('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
    const payload = script.match(/FromBase64String\('([^']+)'\)/u)?.[1];
    expect(JSON.parse(Buffer.from(payload!, 'base64').toString('utf8'))).toEqual({ query, roots: ['C:\\Shared'] });
  });
  test('trims the query before asking the platform index', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quick-files-query-'));
    try {
      let received: string | undefined;
      await searchQuickFiles('  Report  ', { sharedFolders: [root], reader: async query => { received = query; return []; } });
      expect(received).toBe('Report');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  test('unsupported platforms return no candidates and reader errors fail closed', async () => {
    expect(await systemFileReader('linux')('x', new AbortController().signal, [])).toEqual([]);
    expect(await searchQuickFiles('x', { sharedFolders: [tmpdir()], reader: async () => { throw Error('failed'); } })).toEqual([]);
  });
});
