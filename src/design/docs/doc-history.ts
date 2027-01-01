// Private, content-addressed history of document text. The person's document is never rewritten here.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const ID = /^\d{13}-[a-f0-9]{64}$/u;
const HASH = /^[a-f0-9]{64}$/u;
interface RecordFile { time: string; who: string; pieces: string[] }
export interface HistoryEntry { id: string; time: string; who: string }

// Refuse links in every part of our private storage. Never follow a project-supplied link.
async function directory(folder: string, path: string, create: boolean): Promise<string | null> {
  let dir = await realpath(folder);
  for (const part of ['.elanous', 'design', 'history', digest(path)]) {
    dir = join(dir, part);
    if (create) { try { await mkdir(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; } }
    const stat = await lstat(dir).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe history directory');
  }
  return dir;
}
async function regular(file: string): Promise<string> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe history file');
  return readFile(file, 'utf8');
}
async function put(file: string, text: string): Promise<void> {
  try { await writeFile(file, text, { flag: 'wx', mode: 0o600 }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (await regular(file) !== text) throw new Error('History content collision');
  }
}

/** Preserve the old content before the document is replaced. Large data URLs are shared by hash. */
export async function keepVersion(folder: string, path: string, text: string): Promise<void> {
  const dir = (await directory(folder, path, true))!;
  const pieces = text.split(/(data:image\/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+)/gu);
  const hashes: string[] = [];
  for (const piece of pieces) {
    const hash = digest(piece);
    await put(join(dir, `blob-${hash}`), piece);
    hashes.push(hash);
  }
  const time = new Date().toISOString();
  // A UUID avoids collisions if the same content is saved repeatedly in the same millisecond.
  const id = `${String(Date.now()).padStart(13, '0')}-${digest(`${text}:${randomUUID()}`)}`; // not-policy: ISO-era milliseconds have thirteen digits
  const record: RecordFile = { time, who: 'owner', pieces: hashes };
  await put(join(dir, id), JSON.stringify(record));
}

export async function history(folder: string, path: string): Promise<HistoryEntry[]> {
  const dir = await directory(folder, path, false);
  if (!dir) return [];
  const rows: HistoryEntry[] = [];
  for (const id of await readdir(dir)) {
    if (!ID.test(id)) continue;
    const record = JSON.parse(await regular(join(dir, id))) as RecordFile;
    if (typeof record.time === 'string' && typeof record.who === 'string') rows.push({ id, time: record.time, who: record.who });
  }
  return rows.sort((a, b) => b.id.localeCompare(a.id));
}

export async function versionByHash(folder: string, path: string, hash: string): Promise<string | null> {
  if (!HASH.test(hash)) return null;
  for (const entry of await history(folder, path)) {
    const text = await version(folder, path, entry.id);
    if (text !== null && digest(text) === hash) return text;
  }
  return null;
}

export async function version(folder: string, path: string, id: string): Promise<string | null> {
  if (!ID.test(id)) return null;
  const dir = await directory(folder, path, false);
  if (!dir) return null;
  let record: RecordFile;
  try { record = JSON.parse(await regular(join(dir, id))) as RecordFile; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  if (!Array.isArray(record.pieces) || !record.pieces.every((piece) => typeof piece === 'string' && HASH.test(piece))) throw new Error('Invalid history record');
  const chunks: string[] = [];
  for (const hash of record.pieces) {
    const text = await regular(join(dir, `blob-${hash}`));
    if (digest(text) !== hash) throw new Error('Damaged history');
    chunks.push(text);
  }
  return chunks.join('');
}
