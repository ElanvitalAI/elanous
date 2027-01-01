// OVERWRITING-NEEDS-THE-FINGER — a yes from a phone to what replaces or empties a file that has something in it needs its owner's finger, as a deletion does.
// It is looked up on the disk when the question is made: a file that is not there yet or is empty loses nothing, and adding to the end of one loses nothing.
// Where the command does not say which file it writes, the finger is asked for.
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { oneFile, onlyLooks } from '../win-powershell/reading.js';

/** What a word of a command line says; null when only the shell knows (variables, wildcards). */
type Word = string | null;
interface Command { readonly words: Word[]; readonly over: Word[]; readonly added: Word[] }

/** The commands of a line with what each writes to by «>» and «>>». Null when their meaning is not written there. */
function commandsOf(line: string): Command[] | null {
  const all: Command[] = [{ words: [], over: [], added: [] }];
  let into: 'words' | 'over' | 'added' | 'read' = 'words';
  for (let rest = line; rest;) {
    const space = /^(?:[ \t]+|\\\n)/u.exec(rest);
    if (space) { rest = rest.slice(space[0].length); continue; }
    if (/^(?:<<|[()]|[<>]\()/u.test(rest)) return null;
    const between = /^(?:&&|\|\||[;|\n]|&(?!>))/u.exec(rest);
    if (between) { all.push({ words: [], over: [], added: [] }); into = 'words'; rest = rest.slice(between[0].length); continue; }
    const same = /^\d?[<>]&(?:\d|-)/u.exec(rest); // 2>&1
    if (same) { rest = rest.slice(same[0].length); continue; }
    const arrow = /^(?:&|\d)?(>>|>\||>|<)&?/u.exec(rest);
    if (arrow) { into = arrow[1] === '<' ? 'read' : arrow[1] === '>>' ? 'added' : 'over'; rest = rest.slice(arrow[0].length); continue; }
    if (/^#/u.test(rest)) { rest = rest.replace(/^[^\n]*/u, ''); continue; }
    let word: Word = '', home = false;
    if (/^~(?=[/\s;&|<>]|$)/u.test(rest)) { word = process.env.HOME || homedir(); home = true; rest = rest.slice(1); }
    const start = rest;
    while (rest && !/^[\s;&|<>()]/u.test(rest)) {
      const single = /^'([^']*)'/u.exec(rest), double = /^"((?:\\[^]|[^"\\])*)"/u.exec(rest), escaped = /^\\([^\n])/u.exec(rest), bare = /^[^\s;&|<>()'"\\]+/u.exec(rest);
      const piece = single ?? double ?? escaped ?? bare;
      if (!piece) return null;
      if (/`|\$\(/u.test(single ? '' : piece[0])) return null;
      const text: string | null = single ? single[1]! : double ? (/\$/u.test(double[1]!) ? null : double[1]!.replace(/\\([$`"\\])/gu, '$1')) : escaped ? escaped[1]! : /[$*?[{~]/u.test(bare![0]) ? null : bare![0];
      word = word === null || text === null ? null : word + text;
      rest = rest.slice(piece[0].length);
    }
    if (rest === start && !home) return null;
    if (into !== 'read') all.at(-1)![into].push(word);
    into = 'words';
  }
  return all;
}

const KEEPS_DEVICES = /^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/u;
const holds = (path: string): boolean => { try { const at = statSync(path); return at.isFile() && at.size > 0; } catch { return false; } };
const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

// These write in ways that are not read here: which file, only they know.
const WRITERS = /^(?:rsync|tar|bsdtar|unzip|ditto|patch|ed|ex|vim?|nano|cpio|xargs|parallel)$/u;
// These change no content, whatever they name.
const HARMLESS = /^(?:cd|echo|printf|true|false|test|\[|ls|cat|head|tail|grep|rg|wc|pwd|which|env|date|mkdir|touch|chmod|chown|xattr|open|sleep|ps|kill|diff|stat|file|du|df|basename|dirname|read|export|set|find|rm|rmdir|unlink)$/u;
const INTERPRETERS = /^(?:python[\d.]*|node|bun|deno|ruby|perl|php|osascript)$/u;
const CODE_WRITES = /\bopen\(\s*[^)]*["'][wx][bt+]*["']|\.write_(?:text|bytes)\(|\bwriteFile(?:Sync)?\(|\bBun\.write\(|\bFile\.write\(|\btruncate|\bos\.(?:rename|replace)\(|\brename(?:Sync)?\(|\bshutil\.(?:copy\w*|move)\(|\bcopyFile(?:Sync)?\(|\bcp(?:Sync)?\(/gu;
const CODE_NAMES = /\bopen\(\s*["']([^"'\\]+)["']\s*,\s*(?:mode\s*=\s*)?["'][wx][bt+]*["']|\bPath\(\s*["']([^"'\\]+)["']\s*\)\.write_(?:text|bytes)\(|\b(?:writeFile(?:Sync)?|Bun\.write|File\.write)\(\s*["']([^"'\\]+)["']/gu;

/** Does this line replace or empty a file that has something in it? `refused`: a file the computer itself did not let it write in the closed place. */
export function lineOverwrites(line: string, cwd: string, notWritten?: string): boolean {
  const refused = notWritten === undefined ? undefined : resolve(cwd, notWritten); // the computer names it as the command did
  const commands = commandsOf(line);
  if (!commands) return /(?:^|[^>\d&=<-])>(?![>&]|\s*\/dev\/null)|\b(?:cp|mv|tee|truncate|dd|install)\b/u.test(line) || line.search(CODE_WRITES) >= 0 || (refused !== undefined && holds(refused));
  let here = cwd, unknown = false;
  const lost = (word: Word | undefined): boolean => word === undefined || word === null || (!KEEPS_DEVICES.test(word) && holds(resolve(here, word)));
  const added = new Set<string>();
  for (const { words: given, over, added: ends } of commands) {
    if (over.some(lost)) return true;
    for (const end of ends) if (end !== null) added.add(resolve(here, end));
    let words = given;
    while (words.length && (words[0] === null ? false : /^(?:[A-Za-z_]\w*=|command$|nohup$|time$|env$|exec$|sudo$|if$|then$|else$|do$|!$)/u.test(words[0]!))) words = words.slice(1);
    if (!words.length) continue;
    if (words[0] === null) return true;
    const program = basename(words[0]!), args = words.slice(1), options = args.filter((arg): arg is string => arg !== null && /^-./u.test(arg)), rest = args.filter((arg) => arg === null || !/^-./u.test(arg));
    const says = (...names: string[]): boolean => options.some((one) => names.some((name) => name.length > 2 ? one === name || one.startsWith(`${name}=`) : !one.startsWith('--') && one.includes(name[1]!)));
    if (program === 'cd') { if (args.length !== 1 || args[0] === null) here = '\0'; else here = resolve(here, args[0]!); continue; }
    if (here === '\0' && !HARMLESS.test(program)) return true;
    if (program === 'cp' || program === 'mv' || program === 'install' || (program === 'ln' && says('-f', '--force'))) {
      if (says('-n', '--no-clobber')) continue;
      if (says('-t', '--target-directory') || rest.length < 2 || rest.some((one) => one === null)) return true;
      const to = resolve(here, rest.at(-1)!);
      if (isFolder(to) ? rest.slice(0, -1).some((from) => holds(join(to, basename(from!))) || isFolder(resolve(here, from!))) : holds(to)) return true;
    } else if (program === 'ln') continue;
    else if (program === 'tee') { if (!says('-a', '--append') && rest.some(lost)) return true; if (says('-a', '--append')) for (const end of rest) if (end !== null) added.add(resolve(here, end)); }
    else if (program === 'truncate') { if (rest.some((one) => one === null || holds(resolve(here, one)))) return true; }
    else if (program === 'dd') { const to = args.find((one) => one === null || one.startsWith('of=')); if (to !== undefined && lost(to === null ? null : to.slice(3))) return true; }
    else if (program === 'sed' || (program === 'perl' && options.some((one) => /^-\w*i/u.test(one)))) { if (options.some((one) => /^-\w*i|^--in-place/u.test(one))) return true; }
    else if (program === 'curl' || program === 'wget') {
      const at = args.findIndex((one) => one !== null && (program === 'curl' ? /^(?:-\w*o|--output)$/u : /^(?:-\w*O|--output-document)$/u).test(one));
      if (at >= 0 ? lost(args[at + 1]) : options.some((one) => (program === 'curl' ? /^-\w*[OJ]|^-\w*o.|^--(?:output|remote)/u : /^-\w*O.|^--output/u).test(one))) return true;
    } else if (program === 'git') {
      const what = rest[0];
      if (what === null || what === 'restore' || what === 'clean' || (what === 'checkout' && (args.includes('--') || args.includes('.'))) || (what === 'reset' && options.includes('--hard')) || (what === 'stash' && /^(?:drop|clear)$/u.test(rest[1] ?? ''))) return true;
      unknown = true;
    } else if (/^(?:ba|z|da)?sh$/u.test(program)) {
      const at = args.findIndex((one) => one !== null && /^-\w*c$/u.test(one));
      if (at < 0) unknown = true; else if (typeof args[at + 1] !== 'string' || lineOverwrites(args[at + 1]!, here, refused)) return true;
    } else if (INTERPRETERS.test(program)) {
      const code = args.filter((one): one is string => one !== null).join('\n'), writes = code.match(CODE_WRITES)?.length ?? 0, names = [...code.matchAll(CODE_NAMES)].map((one) => (one[1] ?? one[2] ?? one[3])!);
      if (args.includes(null) || writes > names.length || names.some(lost)) return true;
      if (!writes) unknown = true;
    } else if (WRITERS.test(program)) return true;
    else if (program === 'find' ? options.some((one) => /^-(?:exec|ok|fprint)/u.test(one)) : false) return true;
    else if (!HARMLESS.test(program)) unknown = true;
  }
  return unknown && refused !== undefined && !added.has(refused) && holds(refused);
}

const word = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/** Does this call replace or empty a file that has something in it? Changing a passage of a file (Edit) is not that: the change itself says what was there. */
export function overwrites(toolName: string, args: Readonly<Record<string, unknown>> | undefined, cwd: string, refused?: string): boolean {
  const name = toolName.replace(/^functions\./u, '').toLowerCase();
  if (!args) return false;
  if (name === 'write') { const file = word(args.file_path ?? args.filePath ?? args.path); return file === undefined || holds(resolve(cwd, file.startsWith('~/') ? join(process.env.HOME || homedir(), file.slice(2)) : file)); }
  if (name === 'apply_patch' || name === 'applypatch' || name === 'patch') {
    const body = word(args.patch ?? args.input ?? args.diff);
    return body === undefined || /^\*\*\* Delete File: /mu.test(body) || [...body.matchAll(/^\*\*\* (?:Add File|Move to): (.+)$/gmu)].some((one) => holds(resolve(cwd, one[1]!.trim())));
  }
  if (name === 'powershell') {
    const script = word(args.command);
    if (script !== undefined && args.keep) return true; // an earlier script can stand behind every name in it
    if (script === undefined || onlyLooks(script)) return false;
    const one = oneFile(script);
    return one?.does !== 'writes' || (!one.adds && holds(resolve(cwd, one.path)));
  }
  if (!['bash', 'shell', 'runshell', 'exec_command', 'ptyshellstart'].includes(name)) return false;
  const given = args.command ?? args.cmd, list = Array.isArray(given) && given.every((one) => typeof one === 'string') ? given as string[] : null;
  const line = list ? (list.length === 3 && /(?:^|\/)(?:ba|z)?sh$/u.test(list[0]!) && /^-l?c$/u.test(list[1]!) ? list[2]! : list.map((one) => `'${one.replace(/'/gu, `'\\''`)}'`).join(' ')) : word(given);
  const at = word(args.cwd ?? args.workdir);
  return line !== undefined && lineOverwrites(line, at ? resolve(cwd, at) : cwd, refused);
}
