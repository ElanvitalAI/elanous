import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { runtimeRoot } from '../instance/cli-bin.js';
import { isHiddenOrKeyPath } from '../one-box/local.js';

export { isHiddenOrKeyPath };

export type LocalEntryKind = 'program' | 'file';

export interface LocalEntry {
  readonly kind: LocalEntryKind;
  readonly name: string;
  readonly path: string;
  readonly detail: string;
}

export interface FindLocalResult {
  readonly items: readonly LocalEntry[];
  readonly timedOut: boolean;
}

export interface FindLocalOptions {
  readonly baseDir?: string;
  readonly timeoutMs?: number;
  readonly max?: number;
  readonly programDirs?: readonly string[];
  readonly fileDirs?: readonly string[];
  readonly systemSearch?: (query: string, signal: AbortSignal) => Promise<readonly LocalEntry[]>;
}

export interface OpenLocalOptions {
  readonly baseDir?: string;
  readonly checkExists?: boolean;
  readonly openPath?: (targetPath: string) => Promise<void>;
}

const ONE_BOX_POLICY_PATH = join(runtimeRoot(), 'graphs', 'policies', 'one-box.yaml');
const oneBoxPolicy = parse(readFileSync(ONE_BOX_POLICY_PATH, 'utf8')) as {
  find_timeout_ms: number;
  find_max: number;
};

function defaultProgramDirs(home: string): string[] {
  if (process.platform === 'darwin') return ['/Applications', join(home, 'Applications')];
  if (process.platform === 'win32') return [join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs')];
  return ['/usr/share/applications', join(home, '.local', 'share', 'applications')];
}

function defaultFileDirs(home: string): string[] {
  return [join(home, 'Desktop'), join(home, 'Documents'), join(home, 'Downloads')];
}

function scanDirectoryEntries(dirs: readonly string[], kind: LocalEntryKind, needle: string, max: number, baseDir: string): LocalEntry[] {
  const out: LocalEntry[] = [];
  for (const dir of dirs) {
    if (!dir || isHiddenOrKeyPath(dir, baseDir) || !existsSync(dir)) continue;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (isHiddenOrKeyPath(fullPath, dir)) continue;
      if (kind === 'program') {
        const displayName = entry.name.replace(/\.(?:app|desktop|lnk|exe)$/i, '');
        if (!displayName.toLowerCase().includes(needle) && !entry.name.toLowerCase().includes(needle)) continue;
        out.push({ kind: 'program', name: displayName, path: fullPath, detail: dir });
      } else if (entry.isFile()) {
        if (!entry.name.toLowerCase().includes(needle)) continue;
        out.push({ kind: 'file', name: entry.name, path: fullPath, detail: dir });
      } else if (entry.isDirectory()) {
        let subEntries;
        try { subEntries = readdirSync(fullPath, { withFileTypes: true }); } catch { continue; }
        for (const sub of subEntries) {
          const subPath = join(fullPath, sub.name);
          if (!sub.isFile() || isHiddenOrKeyPath(subPath, dir)) continue;
          if (!sub.name.toLowerCase().includes(needle)) continue;
          out.push({ kind: 'file', name: sub.name, path: subPath, detail: fullPath });
          if (out.length >= max) return out;
        }
      }
      if (out.length >= max) return out;
    }
  }
  return out;
}

async function defaultSystemSearch(query: string, signal: AbortSignal): Promise<readonly LocalEntry[]> {
  if (process.platform !== 'darwin') return [];
  return new Promise((resolve, reject) => {
    const child = spawn('mdfind', ['-name', query], { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch { /* already exited */ }
      reject(new Error('search-timeout'));
    };
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.on('error', (err) => { signal.removeEventListener('abort', onAbort); reject(err); });
    child.on('close', () => {
      signal.removeEventListener('abort', onAbort);
      const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      resolve(lines.map(p => {
        const isApp = p.endsWith('.app') || p.startsWith('/Applications/') || p.includes('/Applications/');
        return { kind: isApp ? 'program' : 'file', name: basename(p).replace(/\.app$/i, ''), path: p, detail: p };
      }));
    });
  });
}

/** Find programs and files by name. Never throws on slow/failing system search; never returns hidden or key paths. */
export async function findProgramsAndFiles(query: string, opts: FindLocalOptions = {}): Promise<FindLocalResult> {
  const trimmed = query.trim();
  if (!trimmed) return { items: [], timedOut: false };
  const needle = trimmed.toLowerCase();
  const max = Math.max(1, opts.max ?? oneBoxPolicy.find_max);
  const timeoutMs = Math.max(1, opts.timeoutMs ?? oneBoxPolicy.find_timeout_ms);
  const home = homedir();
  const baseDir = opts.baseDir ?? tmpdir();
  const localPrograms = scanDirectoryEntries(opts.programDirs ?? defaultProgramDirs(home), 'program', needle, max, baseDir);
  const localFiles = scanDirectoryEntries(opts.fileDirs ?? defaultFileDirs(home), 'file', needle, max, baseDir);

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const searchFn = opts.systemSearch ?? defaultSystemSearch;
  let systemItems: readonly LocalEntry[] = [];
  try {
    systemItems = await Promise.race([
      searchFn(trimmed, controller.signal),
      new Promise<readonly LocalEntry[]>((_, reject) => {
        // source: graphs/policies/one-box.yaml (find_timeout_ms)
        timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Error('search-timeout')); }, timeoutMs);
      }),
    ]);
  } catch {
    // Slow or failing system search never blocks local rows or other one-box sources.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  const seen = new Set<string>();
  const merged: LocalEntry[] = [];
  for (const item of [...localPrograms, ...localFiles, ...systemItems]) {
    if (!item.path || isHiddenOrKeyPath(item.path, baseDir) || seen.has(item.path)) continue;
    seen.add(item.path);
    merged.push(item);
    if (merged.length >= max) break;
  }
  return { items: merged, timedOut };
}

async function defaultOpenPath(targetPath: string): Promise<void> {
  const [command, args] = process.platform === 'darwin'
    ? ['open', [targetPath]] as const
    : process.platform === 'win32'
      ? ['cmd.exe', ['/d', '/c', 'start', '', targetPath]] as const
      : ['xdg-open', [targetPath]] as const;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, [...args], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${String(code)}`));
    });
  });
}

/** Open a program or file locally where the person sits, refusing hidden folders and key files. */
export async function openLocalEntry(
  targetPath: string,
  opts: OpenLocalOptions = {},
): Promise<{ ok: true; path: string } | { ok: false; error: 'hidden-or-key-refused' | 'not-found' | 'open-failed'; message: string }> {
  if (isHiddenOrKeyPath(targetPath, opts.baseDir ?? tmpdir())) {
    return { ok: false, error: 'hidden-or-key-refused', message: 'Hidden folders and key files are never offered.' };
  }
  if (opts.checkExists !== false && !existsSync(targetPath)) {
    return { ok: false, error: 'not-found', message: 'The file or program was not found.' };
  }
  try {
    await (opts.openPath ?? defaultOpenPath)(targetPath);
    return { ok: true, path: targetPath };
  } catch (err) {
    return { ok: false, error: 'open-failed', message: err instanceof Error ? err.message : String(err) };
  }
}
