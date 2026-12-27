// COPILOT-GOAL-CONDUCTOR — the folder ports (live and scenes share them): world receptors · snapshot (the receipt's diff, git or
// not — 대표 09:53 a plain folder must work) · text reads · preview copies · check commands. No git command anywhere.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { finishPage } from '../design/page-kit/finish.js';
import { brandPolicy, readBrandKit } from '../../apps/desktop/src/booth-studio/brand-kit.js';
import { pageSource } from '../design/page-kit/lay.js';
import { ignoredPath, unsafePath, type CopilotPolicy, type FolderSnapshot, type WorldFacts } from './goal.js';

/** `> NUL` typed in a Unix-like shell on Windows leaves a real file called NUL (12-24, a class PC). It is never something the person asked for. */
export const isNulFile = (name: string): boolean => name.toUpperCase() === 'NUL';

const HEAD_EXT = /\.(?:md|txt|csv|json|ya?ml|toml|tsv|html?)$/i;
function walk(root: string, ignore: readonly string[], max: number): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length && out.length < max) {
    const dir = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const abs = join(dir, e.name);
      const rel = relative(root, abs).split(sep).join('/');
      if (e.isDirectory()) { if (!ignoredPath(`${rel}/`, ignore)) stack.push(abs); }
      else if (e.isFile() && isNulFile(e.name)) continue; // not listed; the file itself is the person's and is left as it is
      else if (e.isFile() && !ignoredPath(rel, ignore)) out.push(rel);
    }
  }
  return out.sort();
}

export function folderSnapshot(workdir: string, policy: CopilotPolicy): FolderSnapshot {
  const snap: Record<string, { bytes: number; sha256: string }> = {};
  for (const rel of walk(workdir, policy.drive.ignore, policy.drive.snapshotMaxFiles)) {
    try {
      const buf = readFileSync(join(workdir, rel));
      snap[rel] = { bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
    } catch { /* vanished mid-walk */ }
  }
  return snap;
}

export function folderWorld(workdir: string, policy: CopilotPolicy): WorldFacts {
  const files = walk(workdir, policy.drive.ignore, policy.drive.snapshotMaxFiles).slice(0, policy.clarify.worldMaxFiles).map((path) => {
    let bytes = 0;
    try { bytes = statSync(join(workdir, path)).size; } catch { bytes = 0; }
    return { path, bytes };
  });
  const heads: Record<string, string> = {};
  for (const f of files.filter((x) => HEAD_EXT.test(x.path) || /^readme/i.test(x.path)).slice(0, 8)) {
    try { heads[f.path] = readFileSync(join(workdir, f.path), 'utf8').slice(0, policy.clarify.worldHeadBytes); } catch { /* skip */ }
  }
  return { workdir, git: existsSync(join(workdir, '.git')), files, heads };
}

export function folderReadText(workdir: string, path: string, maxBytes: number): string | null {
  if (unsafePath(path)) return null;
  try {
    const bytes = readFileSync(join(workdir, path));
    // What the app laid into a kit page (sheet, pictures) comes before its words and would fill the whole share.
    return /\.html?$/i.test(path) && bytes.length > maxBytes ? Buffer.from(pageSource(bytes.toString('utf8'))).subarray(0, maxBytes).toString('utf8') : bytes.subarray(0, maxBytes).toString('utf8');
  } catch { return null; }
}

/** true = a file changed. A page without the kit's mark, or one already whole, is not touched. */
export function folderFinishPages(workdir: string, paths: readonly string[]): boolean {
  let changed = false;
  // Only the explicitly selected folder's booth kit is consulted. A damaged or
  // unreadable kit must not silently turn into a successful unbranded page.
  let brand: ReturnType<typeof readBrandKit> | undefined;
  try {
    brand = readBrandKit(readFileSync(join(workdir, brandPolicy.projectFile), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const path of paths) {
    if (!/\.html?$/i.test(path) || unsafePath(path)) continue;
    try {
      const html = readFileSync(join(workdir, path), 'utf8');
      const whole = finishPage(html, undefined, brand);
      if (whole !== html) { writeFileSync(join(workdir, path), whole); changed = true; }
    } catch { /* a file that cannot be read stays: the part's own checks speak about it */ }
  }
  return changed;
}

/** A copy under <stateRoot>/copilot/<run>/preview/ — the view opens the copy, so a later round never changes what an event showed. */
export function folderPreview(stateRoot: string, workdir: string, path: string, runId: string): string | null {
  if (unsafePath(path)) return null;
  try {
    // keyed by content: two rounds of the same file keep two previews; the same bytes share one
    const sha = createHash('sha256').update(readFileSync(join(workdir, path))).digest('hex').slice(0, 16);
    const dest = resolve(stateRoot, 'copilot', runId, 'preview', sha, path);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(workdir, path), dest);
    return dest;
  } catch { return null; }
}

const PICTURE: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', ico: 'image/x-icon' };

/** A picture that lies in the goal's folder, for a page made there that shows it (MADE-PAGE-SHOWS-OWN-PICTURES): the person's own photos were
 *  there before the run, so no event names them. Pictures only, and only what really lies inside the folder after links are followed. */
export function folderPicture(workdir: string, path: string, maxBytes: number): { bytes: Buffer; mime: string } | null {
  const mime = PICTURE[path.split('.').at(-1)?.toLowerCase() ?? ''];
  if (!mime || unsafePath(path)) return null;
  try {
    const file = realpathSync(join(workdir, path));
    if (!file.startsWith(realpathSync(workdir) + sep) || PICTURE[file.split('.').at(-1)?.toLowerCase() ?? ''] !== mime) return null;
    const s = statSync(file);
    return s.isFile() && s.size <= maxBytes ? { bytes: readFileSync(file), mime } : null;
  } catch { return null; }
}

/** argv as given (no shell) · cwd = the folder · killed at the timeout (exit 124). */
export function folderRunCommand(workdir: string, argv: readonly string[], timeoutMs: number): Promise<{ exit: number; out: string }> {
  return new Promise((resolveRun) => {
    if (argv.length === 0) { resolveRun({ exit: 127, out: 'empty argv' }); return; }
    let out = '';
    let done = false;
    const child = spawn(argv[0]!, argv.slice(1), { cwd: workdir, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { if (!done) { child.kill('SIGKILL'); done = true; resolveRun({ exit: 124, out: `${out}\ntimed out` }); } }, timeoutMs);
    child.stdout.on('data', (b: Buffer) => { out = (out + b.toString('utf8')).slice(-8000); });
    child.stderr.on('data', (b: Buffer) => { out = (out + b.toString('utf8')).slice(-8000); });
    child.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); resolveRun({ exit: 127, out: e.message }); } });
    child.on('close', (code) => { if (!done) { done = true; clearTimeout(timer); resolveRun({ exit: code ?? 1, out }); } });
  });
}

/**
 * A folder the person typed or pasted, as this daemon can open it. On Windows the daemon runs in WSL, so a Windows path
 * (C:\Users\you\practice · \\wsl.localhost\<distro>\home\you) becomes the same folder seen from Linux (/mnt/c~/practice
 * · /home/you). Any other text is returned as given (the caller still checks it is an absolute, existing folder).
 * Twin of apps/desktop/src/wsl-path.ts windowsToWslPath (the shell maps a folder picked in the native dialog the same way).
 */
export function daemonFolderFromInput(dir: string, platform: string = process.platform): string {
  const path = dir.trim().replace(/^"(.*)"$/, '$1');
  if (platform === 'win32') return path;
  const drive = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(path);
  if (drive) {
    const rest = (drive[2] ?? '').split(/[\\/]+/).filter(Boolean).join('/');
    return `/mnt/${drive[1]!.toLowerCase()}${rest ? `/${rest}` : ''}`;
  }
  const unc = /^\\\\(?:wsl\.localhost|wsl\$)\\[^\\]+(?:\\(.*))?$/i.exec(path);
  if (unc) return `/${(unc[1] ?? '').split('\\').filter(Boolean).join('/')}`;
  return path;
}
