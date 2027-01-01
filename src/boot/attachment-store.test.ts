import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { handleAttachmentUpload } from '../nexus/api/meta-api.js';
import { attachedFilePath, resolveAttachmentPath, saveAttachmentBlob } from './attachment-store.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'attach-store-')); dirs.push(dir); return dir; };
const save = async (baseDir: string, filename: string, from?: 'terminal') => {
  const saved = await saveAttachmentBlob({ blob: new Blob(['x']), filename, baseDir, ...(from ? { from } : {}) });
  if (!saved.ok) throw new Error(`${saved.reason} ${saved.detail}`);
  return saved.entry.path;
};

test('the folder is closed to others, also one that was open before', async () => {
  const dir = root(); chmodSync(dir, 0o755);
  const path = await save(dir, 'a.png');
  expect([dir, join(path, '..')].map((one) => statSync(one).mode & 0o777)).toEqual([0o700, 0o700]);
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test('a link in the place of the folder is refused: nothing is written behind it', async () => {
  const dir = root(); const behind = root(); const link = join(dir, 'store'); symlinkSync(behind, link);
  expect(await saveAttachmentBlob({ blob: new Blob(['x']), filename: 'a.png', baseDir: link })).toMatchObject({ ok: false, reason: 'write-failed' });
  expect(readdirSync(behind)).toEqual([]);
});

test('a picture pasted into a terminal goes after a week, whatever its name; a chat file of a terminal-like name stays', async () => {
  const dir = root();
  const long = `${'아주 긴 이름 '.repeat(30)}.png`;
  const [old, fresh, chat] = [await save(dir, long, 'terminal'), await save(dir, 'new.png', 'terminal'), await save(dir, 'terminal-paste-quote.png')];
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  utimesSync(old, ago(8), ago(8)); utimesSync(chat, ago(20), ago(20)); utimesSync(fresh, ago(6), ago(6));
  await save(dir, 'b.png');
  expect([old, fresh, chat].map((path) => existsSync(path))).toEqual([false, true, true]);
});

test('a terminal picture is found and read like any other attachment; nothing else in its folder is', async () => {
  const dir = root(); const path = await save(dir, 'a.png', 'terminal');
  expect(attachedFilePath(path, dir)).toBe(realpathSync(path));
  expect(resolveAttachmentPath(basename(dirname(path)), dir)).toBe(path);
  expect(statSync(join(dir, 'terminal')).mode & 0o777).toBe(0o700);
  writeFileSync(join(dir, 'terminal', 'loose.png'), 'x');
  expect(attachedFilePath(join(dir, 'terminal', 'loose.png'), dir)).toBeNull();
});

test('the upload door keeps the origin the page names, and only that one', async () => {
  const upload = async (from?: string) => {
    const form = new FormData(); form.append('file', new File(['x'], 'a.png')); if (from) form.append('from', from);
    const made = await handleAttachmentUpload(new Request('http://localhost/v1/attachments', { method: 'POST', headers: { authorization: 'Bearer t' }, body: form }), { bearerToken: 't' });
    const path = (await made.json() as { path: string }).path; dirs.push(dirname(path));
    return basename(dirname(dirname(path)));
  };
  expect([await upload('terminal'), await upload(), await upload('../x')]).toEqual(['terminal', 'attachments', 'attachments']);
});
