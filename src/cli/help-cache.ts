import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, type Dirent, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { format } from 'node:util';

/**
 * CLI-LAZY-IMPORT · non-TUI light lane cache — root help (`eln --help` · `-h` · `--help-all`) is the one answer that needs
 * the complete command tree (src/index.ts · ~4,000 modules · 1.6 s CPU). The text only changes when the code changes, so
 * the first run records it under the universe's state root and later runs print it without loading any registrar.
 *
 * Invalidation (all folded into one key — a changed input is a miss, never a stale hit):
 *  - code: package version · git HEAD (worktree-aware) · every non-test `src/**.ts` file's mtime+size · the entry file
 *  - output shape: argv · stdout TTY/columns · NO_COLOR/FORCE_COLOR · LANG/LC_ALL
 * A cache file carries its own key on the first line; a file whose key line does not match is ignored (corrupt / foreign).
 * Only a clean run (exit 0 · non-empty stdout) is recorded.
 */

export const HELP_CACHE_ARGS: readonly (readonly string[])[] = [['--help'], ['-h'], ['--help-all']];
const KEY_PREFIX = '#elanous-help-cache ';
const KEEP_FILES = 8;

export function isCachedHelpArgs(args: readonly string[]): boolean {
  return HELP_CACHE_ARGS.some((shape) => shape.length === args.length && shape.every((part, index) => part === args[index]));
}

function headOf(root: string): string {
  try {
    let gitDir = join(root, '.git');
    if (!existsSync(gitDir)) return 'no-git';
    if (statSync(gitDir).isFile()) {
      const pointer = readFileSync(gitDir, 'utf8').match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
      if (!pointer) return 'bad-gitfile';
      gitDir = resolve(root, pointer);
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = head.match(/^ref:\s*(.+)$/)?.[1];
    if (!ref) return head;
    // A linked worktree keeps refs in the common dir.
    const common = existsSync(join(gitDir, 'commondir')) ? resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim()) : gitDir;
    for (const dir of [gitDir, common]) {
      const file = join(dir, ref);
      if (existsSync(file)) return `${ref}@${readFileSync(file, 'utf8').trim()}`;
    }
    const packed = join(common, 'packed-refs');
    const line = existsSync(packed) ? readFileSync(packed, 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`)) : undefined;
    return `${ref}@${line?.split(' ')[0] ?? 'unborn'}`;
  } catch (error) {
    return `head-error:${String(error).slice(0, 80)}`;
  }
}

/** mtime+size of every non-test source file — an uncommitted edit to any registrar's help text changes the key. */
function sourceStamp(srcDir: string, hash: ReturnType<typeof createHash>): void {
  let entries: Dirent[];
  try { entries = readdirSync(srcDir, { withFileTypes: true }); } catch { hash.update(`missing:${srcDir}\n`); return; }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const path = join(srcDir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') sourceStamp(path, hash); continue; }
    if (!/\.(ts|tsx|mjs|js|json|ya?ml)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
    try { const s = statSync(path); hash.update(`${path}\0${s.mtimeMs}\0${s.size}\n`); } catch { /* raced away: absent from the key */ }
  }
}

export interface HelpCacheInput {
  /** Package root (the directory holding package.json · src · bin). */
  readonly packageRoot: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly stdout: { readonly isTTY?: boolean; readonly columns?: number };
}

export function helpCacheKey(input: HelpCacheInput): string {
  const hash = createHash('sha256');
  let version = 'unknown';
  try {
    const pkgPath = join(input.packageRoot, 'package.json');
    version = `${(JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }).version ?? '?'}@${statSync(pkgPath).mtimeMs}`;
  } catch { /* unknown package: still keyed by sources */ }
  hash.update(`v1\nargs:${JSON.stringify(input.args)}\nversion:${version}\nhead:${headOf(input.packageRoot)}\n`);
  hash.update(`tty:${input.stdout.isTTY ? 1 : 0}:${input.stdout.columns ?? ''}\n`);
  for (const name of ['NO_COLOR', 'FORCE_COLOR', 'LANG', 'LC_ALL']) hash.update(`${name}=${input.env[name] ?? ''}\n`);
  for (const file of ['bin/elanous.mjs', 'src/index.ts']) {
    try { const s = statSync(join(input.packageRoot, file)); hash.update(`${file}\0${s.mtimeMs}\0${s.size}\n`); } catch { hash.update(`${file}:missing\n`); }
  }
  sourceStamp(join(input.packageRoot, 'src'), hash);
  return hash.digest('hex').slice(0, 32);
}

export function helpCacheDir(stateRoot: string): string {
  return join(stateRoot, 'cache', 'cli-help');
}

/** The cached text for this exact key, or undefined (miss · unreadable · key line mismatch). */
export function readHelpCache(stateRoot: string, key: string): string | undefined {
  try {
    const raw = readFileSync(join(helpCacheDir(stateRoot), `${key}.txt`), 'utf8');
    const newline = raw.indexOf('\n');
    if (newline < 0 || raw.slice(0, newline) !== `${KEY_PREFIX}${key}`) return undefined;
    const text = raw.slice(newline + 1);
    return text.length > 0 ? text : undefined;
  } catch {
    return undefined;
  }
}

export function writeHelpCache(stateRoot: string, key: string, text: string): void {
  if (!text) return;
  const dir = helpCacheDir(stateRoot);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${key}.txt`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${KEY_PREFIX}${key}\n${text}`);
  renameSync(tmp, file);
  // Old keys are dead weight once the code moved on: keep the newest few.
  try {
    const files = readdirSync(dir).filter((name) => name.endsWith('.txt'))
      .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of files.slice(KEEP_FILES)) unlinkSync(join(dir, old.name));
  } catch { /* pruning is best-effort */ }
}

/** Record what this run prints to stdout; write the cache at exit when the run was clean. */
export function captureHelpOutput(stateRoot: string, key: string): void {
  const chunks: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  const log = console.log.bind(console);
  console.log = (...args: unknown[]) => { chunks.push(`${format(...args)}\n`); log(...args); };
  process.on('exit', (code) => {
    if (code !== 0) return;
    try { writeHelpCache(stateRoot, key, chunks.join('')); } catch { /* a cache write never changes the command's result */ }
  });
}
