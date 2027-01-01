// Review metadata is separate from the person's document. Never follow links in private storage.
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface Review {
  id: string;
  requester: string;
  reviewer: string;
  version: string;
  state: 'in-review' | 'approved' | 'changes-requested';
  sentence?: string;
}
export interface ReviewNote { quote: string; sentence: string; version: string; provider: string; model: string }
type Store = { reviews: Record<string, Review[]>; notes?: Record<string, ReviewNote[]>; reviewChecks?: string[]; authors?: Record<string, { version: string; provider: string; model: string }>; [key: string]: unknown };

async function directory(folder: string): Promise<string> {
  let dir = await realpath(folder);
  for (const part of ['.elanous', 'design']) {
    dir = join(dir, part);
    try { await mkdir(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe review directory');
  }
  return dir;
}

async function load(file: string): Promise<Store> {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { reviews: {} }; throw error; }
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Unsafe review file');
    const data = JSON.parse(await handle.readFile('utf8')) as Store;
    if (!data || typeof data !== 'object' || Array.isArray(data) || (data.reviews !== undefined && (!data.reviews || typeof data.reviews !== 'object' || Array.isArray(data.reviews)))) throw new Error('Invalid review file');
    if (data.notes !== undefined && (!data.notes || typeof data.notes !== 'object' || Array.isArray(data.notes))) throw new Error('Invalid notes');
    return { ...data, reviews: data.reviews ?? {} };
  } finally { await handle.close(); }
}

/** A lock fails closed rather than losing another process's update. */
export async function updateReview<T>(folder: string, work: (store: Store) => Promise<T>): Promise<T> {
  const dir = await directory(folder), lock = join(dir, 'docs-review.lock'), file = join(dir, 'docs.json');
  await mkdir(lock);
  const tmp = join(dir, `docs-${randomUUID()}.tmp`);
  try {
    const store = await load(file);
    const result = await work(store);
    await writeFile(tmp, JSON.stringify(store, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    return result;
  } finally { await rm(tmp, { force: true }); await rm(lock, { recursive: true, force: true }); }
}

export async function reviewConfig(folder: string, path: string, version: string) {
  const dir = await directory(folder), data = await load(join(dir, 'docs.json'));
  const checks = data.reviewChecks;
  if (!Array.isArray(checks) || checks.length === 0 || !checks.every((value) => typeof value === 'string' && value.trim().length > 0)) return { ok: false, reason: 'missing-checks' } as const;
  const author = data.authors?.[path];
  if (!author || author.version !== version || typeof author.provider !== 'string' || !author.provider.trim() || typeof author.model !== 'string' || !author.model.trim()) return { ok: false, reason: 'unknown-author' } as const;
  return { ok: true, checks, author } as const;
}

export async function readReviews(folder: string, path: string): Promise<{ reviews: Review[]; notes: ReviewNote[] }> {
  const dir = await directory(folder);
  const data = await load(join(dir, 'docs.json'));
  const reviews = data.reviews[path] ?? [], notes = data.notes?.[path] ?? [];
  if (!Array.isArray(reviews) || !Array.isArray(notes)) throw new Error('Invalid reviews or notes');
  return { reviews, notes };
}
