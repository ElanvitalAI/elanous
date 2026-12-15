import { cp, lstat, mkdir, readFile, readdir, rename, rm, stat, symlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export type StaticGenerationStage = 'prepared' | 'before-swap' | 'after-swap';

export interface PublishStaticGenerationOptions {
  copyDirectory?: (source: string, destination: string) => Promise<void>;
  validateGeneration?: (generation: string) => Promise<void>;
  renamePointer?: (temporaryLink: string, out: string) => Promise<void>;
  onStage?: (stage: StaticGenerationStage) => void;
}

export const LIBGHOSTTY_WASM_FILES = ['ghostty-vt.wasm', 'LICENSE.ghostty', 'VERSION'] as const;

/** Next can emit this HTML even when the export command exits successfully. */
export function isNextPrerenderFallback(html: string): boolean {
  return html.includes('__next_error__');
}

export const WASM_MAGIC_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

export function isLibghosttyWasmRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ELANOUS_LIBGHOSTTY_WASM_DIR?.trim()) || env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM === '1';
}

export function hasWasmMagicHeader(bytes: Uint8Array): boolean {
  return bytes.length >= WASM_MAGIC_HEADER.length
    && WASM_MAGIC_HEADER.every((byte, idx) => bytes[idx] === byte);
}

export async function assertExportedLibghosttyWasm(generation: string): Promise<void> {
  const wasmPath = path.join(generation, 'ghostty-vt.wasm');
  let entry;
  try {
    entry = await lstat(wasmPath);
  } catch {
    throw new Error(`Static generation is missing a regular ghostty-vt.wasm: ${generation}`);
  }
  if (!entry.isFile()) {
    throw new Error(`Static generation is missing a regular ghostty-vt.wasm: ${generation}`);
  }
  const bytes = await readFile(wasmPath);
  if (!hasWasmMagicHeader(new Uint8Array(bytes))) {
    throw new Error(`Static generation ghostty-vt.wasm has an invalid WASM magic header: ${generation}`);
  }
}

async function copyDirectory(source: string, destination: string): Promise<void> {
  await cp(source, destination, { recursive: true, errorOnExist: true, force: false, dereference: true });
}

export async function validateStaticGeneration(generation: string): Promise<void> {
  const indexPath = path.join(generation, 'index.html');
  const index = await lstat(indexPath);
  if (!index.isFile()) throw new Error(`Static generation is missing a regular index.html: ${generation}`);

  // A prerender failure still emits a shell; refuse to publish or serve it
  // (PWA-APP-ROOT-EXPORT-CRASH).
  if (isNextPrerenderFallback(await readFile(indexPath, 'utf8'))) {
    throw new Error(`Static generation index.html is the Next.js prerender fallback shell (__next_error__): ${generation}`);
  }

  const assets = await lstat(path.join(generation, '_next'));
  if (!assets.isDirectory() || (await readdir(path.join(generation, '_next'))).length === 0) {
    throw new Error(`Static generation is missing Next.js assets in _next: ${generation}`);
  }

  const termIndexPath = path.join(generation, 'term', 'index.html');
  let termIndex;
  try {
    termIndex = await lstat(termIndexPath);
  } catch {
    throw new Error(`Static generation is missing a regular term/index.html: ${generation}`);
  }
  if (!termIndex.isFile()) {
    throw new Error(`Static generation is missing a regular term/index.html: ${generation}`);
  }
  if (isNextPrerenderFallback(await readFile(termIndexPath, 'utf8'))) {
    throw new Error(`Static generation term/index.html is the Next.js prerender fallback shell (__next_error__): ${generation}`);
  }

  if (isLibghosttyWasmRequired(process.env)) {
    await assertExportedLibghosttyWasm(generation);
  }
}

async function assertOutCanBeReplaced(out: string): Promise<void> {
  let entry;
  try {
    entry = await lstat(out);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }

  if (!entry.isSymbolicLink()) {
    throw new Error(`Cannot replace ${out}: existing out is not a symlink; stop the service and migrate it explicitly`);
  }
  try {
    await stat(out);
  } catch {
    throw new Error(`Cannot replace ${out}: existing out is a broken symlink`);
  }
}

export async function publishStaticGeneration(
  sourceDirectory: string,
  publishRoot: string,
  options: PublishStaticGenerationOptions = {},
): Promise<string> {
  const source = path.resolve(sourceDirectory);
  const root = path.resolve(publishRoot);
  const generations = path.join(root, '.pwa-generations');
  const out = path.join(root, 'out');
  await assertOutCanBeReplaced(out);
  await mkdir(generations, { recursive: true });

  const generation = path.join(generations, `${Date.now()}-${randomUUID()}`);
  const temporaryLink = path.join(root, `.out-${randomUUID()}.tmp`);
  let committed = false;
  let linkCreated = false;

  try {
    await (options.copyDirectory ?? copyDirectory)(source, generation);
    await (options.validateGeneration ?? validateStaticGeneration)(generation);
    options.onStage?.('prepared');
    await symlink(path.relative(root, generation), temporaryLink, 'dir');
    linkCreated = true;
    options.onStage?.('before-swap');
    await (options.renamePointer ?? rename)(temporaryLink, out);
    linkCreated = false;
    committed = true;
    options.onStage?.('after-swap');
    return generation;
  } finally {
    if (linkCreated) await rm(temporaryLink, { force: true });
    if (!committed) await rm(generation, { recursive: true, force: true });
  }
}
