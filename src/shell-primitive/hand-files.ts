// The files of the person's stop (browser-shared/hand-hold.ts) are not the AI's to write: what the guards that already stand need to know.
// The shell guard (sandbox.ts, closed-place.ts) shuts the folder for a command and all it starts; the file guard and the command guard
// (harness-write-boundary.ts) refuse by name. The app, the service and the person's own terminal write there by themselves.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { HAND_FILES_SHUT, handHold, handsWait, handTurn } from '../browser-shared/hand-hold.js';
import { effectiveInstanceRoot, prodInstanceRoot, userHomeDir } from '../instance/resolve.js';

/** Where the app and where the service keep it: one folder, unless the two were started differently. */
const roots = (): string[] => [...new Set([effectiveInstanceRoot(), process.env.ELANOUS_STATE_DIR?.trim() || prodInstanceRoot(userHomeDir())])];
const FOLDER = 'computer-use';
function real(path: string): string {
  try { return realpathSync(path); } catch { const up = dirname(path); return up === path ? path : join(real(up), basename(path)); }
}
/** Each folder under the name it has and under the one it leads to. */
const folders = (): string[] => [...new Set(roots().flatMap((root) => { const own = resolve(root, FOLDER); return [join(real(dirname(own)), FOLDER), real(own), join(real(dirname(resolve(root))), basename(root), FOLDER)]; }))];
const above = (path: string): string[] => { const all: string[] = []; for (let up = dirname(path); up !== dirname(up); up = dirname(up)) all.unshift(up); return all; };

/** Is the calling turn still stopped? Its commands then run with the folder shut. */
export function handFilesShut(): boolean {
  return roots().some((root) => handTurn.getStore() ? handHold(root).held : handsWait(root));
}

const quoted = (path: string): string => `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** macOS: nothing in the folder is written, linked or removed, and no folder above it is moved away. The last rules of a profile win. */
export function handFileRules(): string[] {
  const shut = folders(), up = [...new Set(shut.flatMap(above))];
  return [`(deny file-write* ${shut.map((path) => `(subpath ${quoted(path)})`).join(' ')})`,
    `(deny file-link ${shut.map((path) => `(subpath ${quoted(path)})`).join(' ')})`,
    `(deny file-write-unlink ${up.map((path) => `(literal ${quoted(path)})`).join(' ')})`];
}
/** Linux: the folder is mounted read-only, and each folder above it is a mount of its own, which cannot be moved. */
function handFileMounts(): string[] {
  const shut = [...new Set(roots().map((root) => real(resolve(root, FOLDER))))].filter((path) => { try { realpathSync(path); return true; } catch { return false; } });
  return [...[...new Set(shut.flatMap(above))].flatMap((path) => ['--bind', path, path]), ...shut.flatMap((path) => ['--ro-bind', path, path])];
}

const starts = new Map<string, boolean>();
/** A boundary inside another one may not start: then the outer one is what there is. */
function canStart(program: string, args: readonly string[]): boolean {
  if (!starts.has(program)) starts.set(program, spawnSync(program, [...args, '/bin/sh', '-c', 'exit 0'], { stdio: 'ignore', timeout: 10_000 }).status === 0); // not-policy: an empty shell; only a hanging boundary meets it
  return starts.get(program)!;
}
const MAC = '/usr/bin/sandbox-exec';
/** What stands before an ordinary command while the person's stop holds; empty where this computer has no such boundary (Windows). */
export function handFileGuard(platform: NodeJS.Platform, bwrap: () => string | null): string[] {
  // A pretended platform (a test) asks nothing of this computer.
  if (platform === 'darwin') return platform !== process.platform || canStart(MAC, ['-p', '(version 1)(allow default)']) ? [MAC, '-p', ['(version 1)', '(allow default)', ...handFileRules()].join('\n')] : [];
  const program = platform === 'linux' ? bwrap() : null;
  return program && canStart(program, ['--dev-bind', '/', '/']) ? [program, '--dev-bind', '/', '/', ...handFileMounts(), '--'] : [];
}
/** Does this command already stand behind these rules (a helper's closed terminal)? Nothing that opens a file may follow them. */
export function standsBehindHandFiles(command: readonly string[], guard: readonly string[]): boolean {
  if (guard.length && guard.every((word, at) => command[at] === word)) return true;
  const rules = handFileRules().join('\n'), profile = command[0] === MAC && command[1] === '-p' ? command[2] ?? '' : '', at = profile.lastIndexOf(rules);
  return at >= 0 && !/\(allow (?:file|default)/u.test(profile.slice(at + rules.length));
}

const same = (path: string): string => process.platform === 'linux' ? path : path.toLowerCase();
/** A file tool never writes there, stop or no stop. */
export function handFileReject(path: string): string | null {
  const target = same(real(resolve(path)));
  return folders().some((folder) => target === same(folder) || target.startsWith(`${same(folder)}/`)) ? HAND_FILES_SHUT : null;
}
/** A command that names the files while the stop holds is refused before anybody is asked. What hides the names meets the shut folder. */
export function handFileCommandReject(command: readonly string[] | string): string | null {
  const text = typeof command === 'string' ? command : command.join(' ');
  return (/hand-(?:stop|go-on)\.json/iu.test(text) || folders().some((folder) => same(text).includes(same(folder)))) && handFilesShut() ? HAND_FILES_SHUT : null;
}
/** The same for a call as the chat sees it, before a question is made of it. */
export function handFileCallReject(args: Record<string, unknown>, cwd: string): string | null {
  if (typeof args.file_path === 'string' && ['content', 'new_string', 'edits'].some((key) => key in args)) {
    const path = args.file_path.replace(/^~(?=\/|$)/u, userHomeDir());
    if (handFileReject(resolve(cwd, path))) return HAND_FILES_SHUT;
  }
  const command = [args.command, args.cmd, args.args, args.input, args.text, args.data].flatMap((part) => typeof part === 'string' ? [part] : Array.isArray(part) ? part.map(String) : []);
  return command.length ? handFileCommandReject(command) : null;
}
