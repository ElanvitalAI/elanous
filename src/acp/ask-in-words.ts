// ROOMS-BROWSER-BESIDE — a question before a tool runs, as one plain sentence: «show.txt 파일에 쓰는 명령을 실행합니다» instead of a line of code. The chat's
// question sheet and the card of a room both read this. It is worked out from the call itself, never from words of the AI. What cannot be said for certain
// is not said (null): the card then shows the input as before. The exact input always stands below the sentence, and it is open when something can be lost
// or can leave this computer. Pure: the page reads it too.

import { namesAnotherComputer, oneFile, onlyLooks } from '../win-powershell/reading.js';

/** `words` = an English screen word with its blanks; the page puts it into the person's language. */
export interface AskWords { readonly words: string; readonly vars?: Readonly<Record<string, string>>; /** The exact input is shown open. */ readonly open?: true; /** The sentence says all of it: the exact input is folded right under it. */ readonly fold?: true; /** It deletes something or writes over a file: asked about each time (`canLose`). */ readonly loses?: true }

const NAME_MAX = 80; // not-policy: one line of a card
const nameOf = (path: string): string => (path.replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1) || path).replace(/\p{C}/gu, '').slice(0, NAME_MAX);

const LOSES = /\b(rm|rmdir|unlink|shred|truncate|mkfs|dd|mv|kill|pkill|killall|sudo|doas|chmod|chown|del|erase|remove-item|rmtree)\b|\bos\.remove\b|\bfs\.rm|--delete\b|\s-delete\b|\bgit\s+(clean|reset|checkout|restore|push|rebase|branch\s+-D)\b/iu;
const LEAVES = /\b(curl|wget|ssh|scp|sftp|rsync|nc|ncat|telnet|ftp|mail|sendmail|gh|aws|gcloud|az|requests|urllib|fetch|invoke-webrequest|iwr)\b|\b(npm|pnpm|yarn|bun|cargo)\s+publish\b|https?:\/\//iu;

const CAN_LOSE: AskWords = { words: 'It runs a command on this computer that can change or delete something for good.', open: true, loses: true };

const PLAIN_VALUE = /^[\p{L}\p{N}_./@%+:,=-]+$/u;
type Piece = { readonly text: string } | { readonly name: string; readonly quoted: boolean };

/** The words of a command line, one list per command. Null for everything whose meaning is not written there: substitutions, wildcards, pipes, redirections, brackets, escapes. */
function commandsOf(line: string): Piece[][][] | null {
  const all: Piece[][][] = [[]];
  let word: Piece[] | null = null;
  const add = (piece: Piece): void => { if (!word) { word = []; all.at(-1)!.push(word); } word.push(piece); };
  for (let i = 0; i < line.length;) {
    const rest = line.slice(i), gap = /^(?:[ \t]+|\n|;|&&|\|\||[12]?>\s*\/dev\/null(?=[\s;]|$)|2>&1(?=[\s;]|$))/u.exec(rest);
    if (gap) { word = null; if (/^(?:\n|;|&&|\|\|)$/u.test(gap[0])) all.push([]); i += gap[0].length; continue; }
    const single = /^'([^']*)'/u.exec(rest), double = /^"([^"\\`]*)"/u.exec(rest), name = /^\$(?:([a-z_]\w*)|\{([a-z_]\w*)\})/u.exec(rest), bare = (word ? null : /^~(?=\/)/u.exec(rest)) ?? /^(?:[\p{L}\p{N}_./@%+:,=-]+|[![\]](?=[\s;]|$))/u.exec(rest);
    if (single) add({ text: single[1]! });
    else if (double) {
      const parts = double[1]!.split(/(\$[a-z_]\w*|\$\{[a-z_]\w*\})/u);
      if (parts.some((part, at) => at % 2 === 0 && part.includes('$'))) return null;
      add({ text: '' });
      parts.forEach((part, at) => { if (part) add(at % 2 ? { name: part.replace(/[${}]/gu, ''), quoted: true } : { text: part }); });
    } else if (name) add({ name: (name[1] ?? name[2])!, quoted: false });
    else if (bare) add({ text: bare[0] });
    else return null;
    i += (single ?? double ?? name ?? bare)![0].length;
  }
  return all;
}

/** The one thing a command deletes, when every part of the command is understood and nothing else in it changes anything. Null otherwise: the general sentence stays. */
function deleted(line: string): AskWords | null {
  const values = new Map<string, string>();
  let gone: { path: string; all: boolean } | null = null;
  for (const command of commandsOf(line) ?? []) {
    const words: string[] = [];
    for (const pieces of command) {
      let word = '';
      for (const piece of pieces) {
        const value = 'text' in piece ? piece.text : values.get(piece.name);
        if (value === undefined || ('name' in piece && !piece.quoted && !PLAIN_VALUE.test(value))) return null;
        word += value;
      }
      words.push(word);
    }
    while (words.length && /^(?:if|then|elif|else|fi)$/u.test(words[0]!)) words.shift();
    const [first, ...args] = words;
    if (first === undefined) continue;
    const set = /^([a-z_]\w*)=([^]*)$/u.exec(first);
    if (set) { if (args.length || values.has(set[1]!)) return null; values.set(set[1]!, set[2]!); continue; }
    if (first === '[' ? args.at(-1) === ']' : ['test', 'echo', 'true', 'ls'].includes(first) || (first === 'printf' && !args[0]?.startsWith('-')) || (first === 'cd' && args.length === 1)) continue;
    if ((first !== 'rm' && first !== '/bin/rm') || gone) return null;
    const end = args.indexOf('--'), options = args.filter((arg, at) => arg.startsWith('-') && (end < 0 || at < end)), paths = args.filter((arg, at) => at !== end && !options.includes(arg));
    if (paths.length !== 1 || options.some((option) => !/^(?:-[firRv]+|--force|--recursive|--verbose)$/u.test(option))) return null;
    gone = { path: paths[0]!, all: options.some((option) => /^-[a-zA-Z]*[rR]|^--recursive$/u.test(option)) };
  }
  const name = gone?.path.replace(/\/+$/u, '').split('/').at(-1) ?? '';
  if (!gone || !name || name === '.' || name === '..' || name.length > NAME_MAX || /\p{C}/u.test(name)) return null;
  return { words: gone.all ? 'It deletes {file} with everything in it. This cannot be undone.' : 'It deletes the file {file}. This cannot be undone.', vars: { file: name }, fold: true, loses: true };
}

/** The files a command writes, as far as it says so itself: «> show.txt», «tee show.txt», «open('show.txt', 'w')», «Path('show.txt').write_text(…)». */
function written(command: string): string[] {
  // A «>» or «tee» inside quotes or a here-document is text, not a redirection: «if a > 11», «->II».
  const shell = command.replace(/(<<-?\s*\\?["']?(\w+)["']?[^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/gu, '$1');
  const quoted = [...shell.matchAll(/\\.|'[^']*'|"(?:\\.|[^"\\])*"/gu)].map((m) => [m.index, m.index + m[0].length] as const);
  const outside = (m: RegExpMatchArray): boolean => !quoted.some(([from, to]) => m.index! >= from && m.index! < to);
  const found = [
    ...[...shell.matchAll(/(?<![0-9&<>=-])>{1,2}\s*(?:"([^"]+)"|'([^']+)'|([^\s"'&|;<>()]+))/gu)].filter(outside),
    ...[...shell.matchAll(/\btee\s+(?:-a\s+)?(?:"([^"]+)"|'([^']+)'|([^\s"'&|;<>()-][^\s"'&|;<>()]*))/gu)].filter(outside),
    ...command.matchAll(/\bopen\(\s*\\?["']([^"'\\]+)\\?["']\s*,\s*\\?["'][wax]/gu),
    // «p = Path('show.txt')» … «p.write_text(…)» or «p.open('w')»: which one is written is certain only when one is named.
    ...(/\.write_(?:text|bytes)\(|\.open\(\s*\\?["'][wax]/u.test(command) ? ((paths) => (paths.length === 1 ? paths : []))([...command.matchAll(/\bPath\(\s*\\?["']([^"'\\]+)\\?["']\s*\)/gu)]) : []),
  ].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
  return [...new Set(found.filter((path) => path && !path.startsWith('/dev/')))];
}

function command(text: string): AskWords {
  if (LOSES.test(text)) return deleted(text) ?? CAN_LOSE;
  if (LEAVES.test(text)) return { words: 'It runs a command that can reach outside this computer.', open: true };
  const files = written(text);
  if (files.length === 1) return { words: 'It runs a command that writes the file {file}.', vars: { file: nameOf(files[0]!) }, loses: true };
  if (files.length > 1) return { words: 'It runs a command that writes {count} files.', vars: { count: String(files.length) }, loses: true };
  return { words: 'It runs a command on this computer.' };
}

/** PowerShell is another language: what is not read for certain can change something, and is asked about each time. */
function powerShell(script: string): AskWords {
  if (onlyLooks(script)) return { words: 'It runs a command on this computer.' };
  const one = oneFile(script), file = one ? nameOf(one.path) : '';
  if (one?.does === 'deletes') return { words: one.all ? 'It deletes {file} with everything in it. This cannot be undone.' : 'It deletes the file {file}. This cannot be undone.', vars: { file }, fold: true, loses: true };
  if (one) return { words: 'It runs a command that writes the file {file}.', vars: { file }, open: true, loses: true };
  return namesAnotherComputer(script) ? { words: 'It runs a command that can reach outside this computer.', open: true, loses: true } : CAN_LOSE;
}

function patch(text: string): AskWords | null {
  const parts = [...text.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$/gmu)], [only] = parts;
  if (!only) return null;
  if (parts.length === 1 && only[1] === 'Delete') return { words: 'It deletes the file {file}. This cannot be undone.', vars: { file: nameOf(only[2]!) }, fold: true, loses: true };
  if (parts.some((p) => p[1] === 'Delete')) return { words: 'It changes files, and deletes at least one.', open: true, loses: true };
  if (parts.length > 1) return { words: 'It changes {count} files.', vars: { count: String(parts.length) }, ...(parts.some((p) => p[1] === 'Update') ? { loses: true as const } : {}) };
  return only[1] === 'Add' ? { words: 'It makes the new file {file}.', vars: { file: nameOf(only[2]!) } } : { words: 'It changes the file {file}.', vars: { file: nameOf(only[2]!) }, loses: true };
}

/** Whether the call can delete or overwrite something for good: such a call is asked about each time. The mark says it, never the wording of the sentence. */
export function canLose(toolName: string, args: unknown): boolean {
  return askInWords(toolName, args)?.loses === true;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value
  : Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string') ? value.join(' ') : undefined);

export function askInWords(toolName: string, args: unknown): AskWords | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const input = args as Record<string, unknown>, name = toolName.replace(/^functions\./u, '').toLowerCase();
  if (input.browserConfirmation) return null; // its site, its button and what is sent are read one by one
  const file = text(input.file_path ?? input.filePath ?? input.path ?? input.notebook_path);
  switch (name) {
    case 'write': return file ? { words: 'It writes the file {file}. One that is there already is replaced.', vars: { file: nameOf(file) }, loses: true } : null;
    case 'edit': case 'multiedit': case 'notebookedit': return file ? { words: 'It changes the file {file}.', vars: { file: nameOf(file) }, loses: true } : null;
    case 'apply_patch': case 'applypatch': case 'patch': { const body = text(input.patch ?? input.input ?? input.diff); return body ? patch(body) : null; }
    case 'bash': case 'shell': case 'runshell': case 'exec_command': case 'ptyshellstart': case 'codex exec': {
      const given = input.command ?? input.cmd;
      // A list of words has lost its quotes: only the text handed to a shell is still a command line.
      const shell = Array.isArray(given) && given.length === 3 && /(?:^|\/)(?:ba|z)?sh$/u.test(String(given[0])) && /^-l?c$/u.test(String(given[1])) ? text(given[2]) : undefined;
      const line = shell ?? [text(given), text(input.args)].filter(Boolean).join(' ');
      if (!line) return null;
      const said = command(line);
      return said.fold && shell === undefined && (typeof given !== 'string' || input.args !== undefined) ? CAN_LOSE : said;
    }
    case 'powershell': { const script = text(input.command); return script ? (input.keep ? CAN_LOSE : powerShell(script)) : null; } // in a kept session an earlier script can stand behind a name
    case 'ptyshellsend': case 'webterminalinput': return { words: 'It types into an open terminal.', open: true };
    case 'design_change': { const drawing = text(input.drawing); return drawing ? { words: 'It changes the drawing «{drawing}».', vars: { drawing: drawing.slice(0, NAME_MAX) }, open: true } : null; }
    case 'spawncodingagentheadless': case 'drivecodingagentheadless': case 'selfimplement': case 'elanoushold': case 'acpsessioncreate':
    case 'acpsessionresume': case 'acpsessionspawnsub': case 'acpsessionstartbackground': case 'acpplanthenexecute': case 'acpsessionsend': {
      const task = text(input.prompt ?? input.initialMessage ?? input.planPrompt ?? input.message ?? input.task ?? input.goal) ?? '-';
      return { words: 'Shall I hand this work to a coding AI? Task: {task} · Folder: {folder} · It runs on the subscription signed in on this computer.',
        vars: { task: task.replace(/\s+/gu, ' ').slice(0, NAME_MAX), folder: text(input.cwd) ?? '-' }, open: true };
    }
    case 'skill_exec': return { words: 'It runs a saved skill on this computer.', open: true };
    case 'schedule_manage': return ['list', 'inspect'].includes(String(input.action ?? 'list')) ? null
      : input.action === 'delete' ? { words: 'It deletes a scheduled job on this computer.', open: true, loses: true } : { words: 'It changes a scheduled job on this computer.', open: true };
    case 'se_build': return ['list', 'status'].includes(String(input.action ?? 'list')) ? null : { words: 'It stops a running build.', open: true };
    case 'convene_organ': return { words: 'It starts an agent team on this task.', open: true };
    case 'creative_upload': return { words: 'It sends a file from this computer to the picture service.', open: true };
    case 'creative_soul_id': return ['list', 'get'].includes(String(input.action ?? 'list')) ? null : { words: 'It trains a character from your pictures. This spends credits.', open: true };
    case 'ptycontrol': return { words: 'It types into an open terminal.', open: true };
    default: return null;
  }
}
