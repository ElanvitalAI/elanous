import { createHash } from 'node:crypto';
import { constants, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { dispatchGraphTriggerRun, DispatchGraphTriggerRunInput } from './graph-trigger-dispatch.js';

/** Read the chosen folder from the existing storyboard policy. An absent selection never scans. */
export function productPhotoFolder(policyPath: string): string | undefined {
  const policy = parse(readFileSync(policyPath, 'utf8')) as unknown;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('Invalid storyboard policy');
  const folder = (policy as Record<string, unknown>).product_photo_folder;
  if (folder == null || folder === '') return undefined;
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('Invalid product photo folder');
  return folder;
}

/** A tick's view of the one chosen directory. Unchosen means no filesystem access. */
export async function dispatchProductPhotos(options: {
  folder?: string | null;
  graphPath: string;
  graphId: string;
  registryRoot: string;
  stateRoot: string;
  dispatch?: typeof dispatchGraphTriggerRun;
  graphRunOptions?: NonNullable<Parameters<typeof dispatchGraphTriggerRun>[1]>['graphRunOptions'];
  /** Reorder or defer candidates before their dedupe registration is written. */
  prepare?: (inputs: DispatchGraphTriggerRunInput[]) => Promise<DispatchGraphTriggerRunInput[]>;
  beforeDispatch?: (input: DispatchGraphTriggerRunInput) => Promise<boolean>;
}) {
  if (!options.folder?.trim()) return [];
  const entries = await readdir(options.folder, { withFileTypes: true });
  const inputs: DispatchGraphTriggerRunInput[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    // Never follow a directory or symlink out of the selected folder.
    if (!entry.isFile() || !/\.(?:png|jpe?g|webp|gif)$/i.test(entry.name)) continue;
    const path = join(options.folder, entry.name);
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let first: Buffer;
    let second: Buffer;
    try {
      const before = await file.stat();
      if (!before.isFile()) continue;
      first = await file.readFile();
      second = Buffer.alloc(first.length);
      const read = await file.read(second, 0, second.length, 0);
      const after = await file.stat();
      if (before.size !== after.size || before.size !== first.length || read.bytesRead !== second.length) continue;
    } finally { await file.close(); }
    if (!first.length || !first.equals(second)) continue;
    const hash = createHash('sha256').update(second).digest('hex');
    const input: DispatchGraphTriggerRunInput = {
      graphId: options.graphId, graphPath: options.graphPath,
      triggerId: 'product-photo', dedupeKey: hash,
      payload: { photo: path, contentHash: hash },
    };
    inputs.push(input);
  }
  const results = [];
  for (const input of options.prepare ? await options.prepare(inputs) : inputs) {
    if (options.beforeDispatch && !(await options.beforeDispatch(input))) continue;
    const dispatch = options.dispatch ?? (await import('./graph-trigger-dispatch.js')).dispatchGraphTriggerRun;
    results.push(await dispatch(input, {
      registryRoot: options.registryRoot, stateRoot: options.stateRoot, graphRunOptions: options.graphRunOptions,
    }));
  }
  return results;
}
