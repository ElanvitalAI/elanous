import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { parse } from 'yaml';

// DESKTOP-ELN-NO-SETUP (대표 12-06 15:5x «왜 물어보나 · 브라우저 때문에 영향받으면 안 됨 · 바로 eln CLI 로 들어가야죠») — a terminal the
// desktop app opened (a desktop pane: the daemon spawns it with this marker) is already inside the app that holds the web
// app. An `eln` started there goes straight to its chat screen: no «Elanous is also running in the background» line, no
// «Choose setup» chooser, no provider menu (the chat's first turn names the next step when nothing is set up yet — the same
// path an els pane takes). A plain terminal keeps the first-run flow as it is.

/** Set to `1` in the shell of every desktop pane (src/desktop-overview/live-panes.ts desktopPaneSpawnEnv). */
export const ENV_DESKTOP_TERMINAL = 'ELANOUS_DESKTOP_TERMINAL';

export function insideDesktopTerminal(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): boolean {
  return env[ENV_DESKTOP_TERMINAL] === '1';
}

interface TerminalKitPolicy {
  configs: string[];
  fontDirectory: string;
  fontExtensions: string[];
  maxConfigBytes: number;
  maxFontBytes: number;
  maxFiles: number;
  maxFontDepth: number;
  brew: Record<'formula' | 'cask', string[]>;
}

function terminalKitPolicy(): TerminalKitPolicy {
  return parse(readFileSync(new URL('../../graphs/policies/machine-terminal-kit.yaml', import.meta.url), 'utf8'));
}

const kitDirectory = (capture: string) => `${capture}.terminal-kit`;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function pathParts(path: string): string[] {
  return path.split('/');
}

function fileLimit(policy: TerminalKitPolicy, path: string): number {
  const parts = pathParts(path);
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part))) return 0;
  if (policy.configs.includes(path)) return policy.maxConfigBytes;
  return path.startsWith(`${policy.fontDirectory}/`)
    && parts.length <= pathParts(policy.fontDirectory).length + policy.maxFontDepth + 1
    && policy.fontExtensions.includes(extname(path).toLowerCase()) ? policy.maxFontBytes : 0;
}

function checkedPath(root: string, path: string, createParents = false): string {
  let current = root;
  const parts = pathParts(path);
  const leaf = parts.pop()!;
  for (const part of parts) {
    current = join(current, part);
    let stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat && createParents) {
      try { mkdirSync(current); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      stat = lstatSync(current);
    }
    if (stat && !stat.isDirectory()) throw new Error('terminal kit requires real directories');
  }
  return join(current, leaf);
}

function readKitFile(path: string, limit: number): Buffer {
  // Darwin rejects symlinks in all components with O_NOFOLLOW_ANY.
  const noFollow = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | noFollow);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('invalid terminal kit file');
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const chunk = readSync(fd, bytes, count, bytes.length - count, null);
      if (!chunk) break;
      count += chunk;
    }
    if (count !== stat.size) throw new Error('terminal kit file changed while reading');
    return bytes.subarray(0, count);
  } finally {
    closeSync(fd);
  }
}

interface TerminalKitFile {
  path: string;
  sha256: string;
}

/** The private JSON is the manifest. Its sibling directory holds the transferable bytes. */
export function exportTerminalKit(home: string, capture: string): TerminalKitFile[] {
  const policy = terminalKitPolicy();
  const root = realpathSync(home);
  const files: TerminalKitFile[] = [];
  const bundle = kitDirectory(capture);
  mkdirSync(bundle, { mode: 0o700 });
  const save = (path: string, limit: number) => {
    if (files.length >= policy.maxFiles) throw new Error('terminal kit exceeds file limit');
    const bytes = readKitFile(checkedPath(root, path), limit);
    const destination = checkedPath(bundle, path, true);
    writeFileSync(destination, bytes, { flag: 'wx', mode: 0o600 });
    files.push({ path, sha256: digest(bytes) });
  };
  try {
    for (const path of policy.configs) {
      const stat = lstatSync(checkedPath(root, path), { throwIfNoEntry: false });
      if (stat?.isFile()) save(path, policy.maxConfigBytes);
    }
    const scan = (path: string, depth: number) => {
      const directory = checkedPath(root, path);
      if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const child = `${path}/${entry.name}`;
        if (entry.isDirectory() && depth < policy.maxFontDepth) scan(child, depth + 1);
        if (entry.isFile() && fileLimit(policy, child)) save(child, policy.maxFontBytes);
      }
    };
    scan(policy.fontDirectory, 0);
    return files;
  } catch (error) {
    rmSync(bundle, { recursive: true, force: true });
    throw error;
  }
}

export function terminalKitFromCapture(capture: unknown) {
  if (!capture || typeof capture !== 'object' || !('platform' in capture) || capture.platform !== 'darwin'
    || !('terminalKit' in capture)) return undefined;
  const policy = terminalKitPolicy();
  const entries = capture.terminalKit;
  const seen = new Set<string>();
  if (!Array.isArray(entries) || entries.length > policy.maxFiles || !entries.every((entry): entry is TerminalKitFile => {
    if (!entry || typeof entry.path !== 'string' || !fileLimit(policy, entry.path)
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)
      || seen.has(entry.path.toLowerCase())) return false;
    seen.add(entry.path.toLowerCase());
    return true;
  })) throw new Error('invalid terminal kit manifest');
  const brew = (['formula', 'cask'] as const).flatMap(kind => policy.brew[kind].map(name => ({ name, kind })));
  return { policy, entries, brew };
}

export function reconcileTerminalKit(
  kit: NonNullable<ReturnType<typeof terminalKitFromCapture>>,
  home: string,
  capture: string,
  apply: boolean,
) {
  const root = realpathSync(home);
  const bundle = kitDirectory(resolve(capture));
  return kit.entries.map(({ path, sha256 }) => {
    try {
      const limit = fileLimit(kit.policy, path);
      const target = checkedPath(root, path);
      if (lstatSync(target, { throwIfNoEntry: false })) {
        return { path, status: digest(readKitFile(target, limit)) === sha256 ? 'matching' : 'different' };
      }
      if (!lstatSync(bundle, { throwIfNoEntry: false })?.isDirectory()) return { path, status: 'payload-unavailable' };
      const bytes = readKitFile(checkedPath(realpathSync(bundle), path), limit);
      if (digest(bytes) !== sha256) return { path, status: 'payload-mismatch' };
      if (!apply) return { path, status: 'missing' };
      const destination = checkedPath(root, path, true);
      const staging = mkdtempSync(join(dirname(destination), '.eln-kit-'));
      try {
        const temporary = join(staging, basename(destination));
        writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
        // Publish completed bytes without replacing an existing file, including a concurrent install.
        linkSync(temporary, destination);
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
      return { path, status: 'copied' };
    } catch {
      return { path, status: 'unavailable' };
    }
  });
}
