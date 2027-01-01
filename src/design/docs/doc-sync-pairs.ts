import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, realpath, rename } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { listDocs, readDoc, type DocFile } from './doc-files.js';
import { updateReview } from './doc-review.js';

/** Mark only unambiguous kept-both names in the same folder; never inspect or change their content. */
export function markSyncPairs<T extends Pick<DocFile, 'path'>>(files: readonly T[]): (T & { readonly syncPair?: string })[] {
  const paths = new Set(files.map(file => file.path));
  const copies = new Map<string, string[]>();
  for (const { path } of files) {
    const match = /^(.*) \(다른 컴퓨터 ([^/()]+)\)(\.[^/.]+)$/u.exec(path);
    if (!match) continue;
    const original = `${match[1]}${match[3]}`;
    if (!paths.has(original)) continue;
    const existing = copies.get(original) ?? [];
    existing.push(path);
    copies.set(original, existing);
  }
  const pairs = new Map<string, string>();
  for (const [original, others] of copies) {
    if (others.length !== 1 || copies.has(others[0]!)) continue;
    pairs.set(original, others[0]!);
    pairs.set(others[0]!, original);
  }
  return files.map(file => {
    const syncPair = pairs.get(file.path);
    return syncPair ? { ...file, syncPair } : file;
  });
}

type KeptPair = { original: string; other: string };

async function keptPairs(root: string): Promise<KeptPair[]> {
  let dir = await realpath(root);
  try {
    for (const part of ['.elanous', 'design']) {
      dir = join(dir, part);
      const stat = await lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe document metadata directory');
    }
    const file = await open(join(dir, 'docs.json'), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (!(await file.stat()).isFile()) throw new Error('Unsafe document metadata file');
      const data = JSON.parse(await file.readFile('utf8')) as { syncKeptPairs?: unknown };
      if (data.syncKeptPairs === undefined) return [];
      if (!Array.isArray(data.syncKeptPairs) || !data.syncKeptPairs.every(pair => pair && typeof pair.original === 'string' && typeof pair.other === 'string')) throw new Error('Invalid kept pairs');
      return data.syncKeptPairs as KeptPair[];
    } finally { await file.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function visibleSyncPairs<T extends Pick<DocFile, 'path'>>(root: string, files: readonly T[]): Promise<(T & { readonly syncPair?: string })[]> {
  const marked = markSyncPairs(files);
  if (!marked.some(file => file.syncPair)) return marked;
  const kept = await keptPairs(root);
  return marked.map(file => {
    if (!file.syncPair || !kept.some(pair => (pair.original === file.path && pair.other === file.syncPair) || (pair.other === file.path && pair.original === file.syncPair))) return file;
    const { syncPair: _pair, ...rest } = file;
    return rest as T;
  });
}

export async function keepBoth(root: string, original: string, other: string, originalVersion: string, otherVersion: string): Promise<'ok' | 'changed' | 'not-pair'> {
  const files = await visibleSyncPairs(root, (await listDocs(root)).files);
  if (!files.some(file => file.path === original && file.syncPair === other)) return 'not-pair';
  return updateReview(root, async store => {
    if (Array.isArray(store.syncKeptPairs) && store.syncKeptPairs.some(pair => pair?.original === original && pair?.other === other)) return 'not-pair' as const;
    const [first, second] = await Promise.all([readDoc(root, original), readDoc(root, other)]);
    if (!first.ok || !second.ok || first.version !== originalVersion || second.version !== otherVersion) return 'changed' as const;
    const pairs = store.syncKeptPairs;
    if (pairs !== undefined && (!Array.isArray(pairs) || !pairs.every(pair => pair && typeof pair.original === 'string' && typeof pair.other === 'string'))) throw new Error('Invalid kept pairs');
    store.syncKeptPairs = [...(pairs ?? []), { original, other }];
    return 'ok' as const;
  });
}

/** Move the unchosen file, without reading or rewriting its bytes. */
export async function chooseOriginal(root: string, original: string, other: string, originalVersion: string, otherVersion: string, chooseOther = false): Promise<'ok' | 'changed' | 'not-pair'> {
  const files = await visibleSyncPairs(root, (await listDocs(root)).files);
  if (!files.some(file => file.path === original && file.syncPair === other)) return 'not-pair';
  return updateReview(root, async store => {
    if (Array.isArray(store.syncKeptPairs) && store.syncKeptPairs.some(pair => pair?.original === original && pair?.other === other)) return 'not-pair' as const;
    const [first, second] = await Promise.all([readDoc(root, original), readDoc(root, other)]);
    if (!first.ok || !second.ok || first.version !== originalVersion || second.version !== otherVersion) return 'changed' as const;
    const rootPath = await realpath(root);
    const away = join(rootPath, 'put-away');
    await mkdir(away, { recursive: true });
    const state = await lstat(away);
    if (!state.isDirectory() || state.isSymbolicLink() || await realpath(away) !== away) throw new Error('unsafe put-away directory');
    const destination = join(away, randomUUID());
    await mkdir(destination);
    if (chooseOther) {
      // Preserve the original before replacing its name; a failed rename leaves both inputs intact.
      await copyFile(join(rootPath, original), join(destination, basename(original)), constants.COPYFILE_EXCL);
      await rename(join(rootPath, other), join(rootPath, original));
    } else {
      await rename(join(rootPath, other), join(destination, basename(other)));
    }
    return 'ok' as const;
  });
}
