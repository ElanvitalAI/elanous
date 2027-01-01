// CHAT-LOOKS-WITHOUT-ASKING — a shell command that only looks («pwd && ls -la») runs without a permission question.
// The CEO (12-28) asked a simple question in the app's chat and got «Run this action? Bash» for `pwd && ls -la`.
//
// A positive list, read word by word: every part must begin with a program that cannot change anything in the form it is written in. Anything
// this reader does not know (a variable, a substitution, a file written, an unknown flag, a program outside the list) is still asked about.
// A look at a place that keeps keys or sign-ins is asked about too: looking there is not harmless.
// 세 얼굴: 관측 = `acp.approval look-only` (no command text) / 판단 근거 = the list below / 인계 = the question, as before.

import { onlyLooks } from '../win-powershell/reading.js';

type Check = (args: readonly string[]) => boolean;

/** Every flag must match; words without a dash are files or patterns. */
const flags = (allowed: RegExp): Check => (args) => {
  const end = args.indexOf('--');
  return (end < 0 ? args : args.slice(0, end)).every((a) => !a.startsWith('-') || a === '-' || allowed.test(a));
};
const none: Check = (args) => args.length === 0;

const LOOKS: Readonly<Record<string, Check>> = {
  pwd: flags(/^-[LP]$/), whoami: none, uptime: none, hostname: none, sw_vers: flags(/^-?-[A-Za-z]+$/), uname: flags(/^-[amnprsv]+$/),
  date: (args) => args.every((a) => a === '-u' || a.startsWith('+')),
  echo: flags(/^-[neE]+$/), true: none, cd: (args) => args.length <= 1,
  ls: flags(/^(-[1aAdFfGhHilLnopQrRsStTuUx@]+|--(color|sort|time)(=\w+)?)$/),
  cat: flags(/^-[nbseStTuvA]+$/), head: flags(/^-([qv]|[nc]\d*|\d+)$/), tail: flags(/^-([qvr]|[nc]\+?\d*|\d+)$/), wc: flags(/^-[clmwL]+$/),
  grep: flags(/^(-([abcEFGhHiIlLnoqrRsvwxPz]+|[mABC]\d*|e)|--(include|exclude|exclude-dir|color|max-count)(=.*)?|--line-number)$/),
  cut: flags(/^-[bcdfs]\S*$/), stat: flags(/^-[fFLlnqrstx]\S*$/), file: flags(/^-[bhIiL]+$/), du: flags(/^-([achHkLmPsx]+|d\d*)$/), df: flags(/^-[ahHiklmPT]+$/),
  which: flags(/^-[as]+$/), basename: flags(/^-[as]$/), dirname: flags(/^$/), realpath: flags(/^-[q]$/), readlink: flags(/^-[fn]+$/),
  uniq: (args) => args.every((a) => /^-[cdiu]+$/.test(a)), // a second file name would be written
  sort: flags(/^-([bdfghiMnrsuVz]+|[kt]\S*)$/), // no -o, no --output, no --compress-program
  tr: flags(/^-[cCdsu]+$/),
  ps: (args) => args.every((a) => /^(aux|-ef|-ax|-A|-o|-p|\d+(,\d+)*|(pid|ppid|etime|comm|pcpu|pmem|rss|stat|user|=|,)+)$/.test(a)), // never the environment of a program
  find: (args) => args.every((a) => !a.startsWith('-') || /^-(name|iname|path|ipath|type|maxdepth|mindepth|mtime|mmin|size|newer|empty|not|o|a|print|prune)$/.test(a)),
  sed: (args) => args[0] === '-n' && /^\d+(,(\d+|\$))?p$/.test(args[1] ?? '') && args.slice(2).every((a) => !a.startsWith('-')),
};

/** Places whose content is a key or a sign-in. */
const KEPT = /(^|[/~])(\.(ssh|gnupg|aws|kube|docker|netrc|npmrc|pgpass|git-credentials|elanous[\w-]*|claude|codex|gemini|config\/(gcloud|gh))(\/|$))|\.env\b|\.(pem|key|p12|pfx|kdbx|keychain(-db)?)$|id_(rsa|ed25519|ecdsa)|credential|secret|password|passwd|token|keychain|cookies|login data|\/proc\/|\/etc\/(shadow|master)|(^|\/)\.[^/]*[*?[]/i;

/** The words of each part, or null when something in the text is not plain words. */
function parts(command: string): string[][] | null {
  const out: string[][] = [[]];
  let word: string | null = null;
  const endWord = (): void => { if (word !== null) out.at(-1)!.push(word); word = null; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      word = (word ?? '') + command.slice(i + 1, end); i = end;
    } else if (c === '"') {
      const end = command.indexOf('"', i + 1), text = end < 0 ? '' : command.slice(i + 1, end);
      if (end < 0 || /[$`\\!]/.test(text)) return null;
      word = (word ?? '') + text; i = end;
    } else if (/^(2>\/dev\/null|2>&1)(?=$|[\s;|&])/.test(command.slice(i)) && word === null) {
      i += command.startsWith('2>&1', i) ? 3 : 10;
    } else if (c === ' ' || c === '\t') endWord();
    else if (c === '\n' || c === ';' || c === '|' || (c === '&' && command[i + 1] === '&')) {
      endWord(); out.push([]);
      if (command[i + 1] === c) i += 1;
    } else if (/[$`\\<>(){}&#!^]/.test(c)) return null;
    else word = (word ?? '') + c;
  }
  endWord();
  while (out.length > 1 && !out.at(-1)!.length) out.pop(); // «ls;»
  return out;
}

export function isLookOnlyCommand(command: unknown): boolean {
  if (typeof command !== 'string' || !command.trim() || command.length > 2000) return false; // not-policy: a longer text is a script
  const found = parts(command);
  return !!found && found.every(([head, ...args]) => head !== undefined && Object.hasOwn(LOOKS, head) && LOOKS[head]!(args) && !args.some((a) => KEPT.test(a)));
}

const SHELL = new Set(['bash', 'shell', 'runshell', 'exec_command']);
/** What a shell tool may carry besides the command without being asked about: nothing that changes how it runs. */
const PLAIN_ARGS = new Set(['command', 'cmd', 'description', 'timeout', 'timeoutms', 'timeout_ms']);

/** A shell call that carries only its command (nothing that changes how it runs). */
export function plainShellCommand(toolName: string, args: Readonly<Record<string, unknown>> | undefined): string | null {
  if (toolName !== 'Bash' || !args || typeof args.command !== 'string' || !args.command.trim()) return null;
  return Object.keys(args).every((key) => PLAIN_ARGS.has(key.toLowerCase()) || args[key] === undefined || args[key] === null) && args.cmd === undefined ? args.command : null;
}

export function isLookOnlyCall(toolName: string, args: Readonly<Record<string, unknown>> | undefined): boolean {
  const name = toolName.replace(/^functions\./, '').toLowerCase();
  if (name === 'powershell') return !!args && Object.keys(args).every((key) => PLAIN_ARGS.has(key.toLowerCase()) || key === 'version' || args[key] === undefined || args[key] === null) && args.cmd === undefined && !!onlyLooks(args.command);
  if (!SHELL.has(name) || !args || Object.keys(args).some((key) => !PLAIN_ARGS.has(key.toLowerCase()) && args[key] !== undefined && args[key] !== null)) return false;
  if (args.command !== undefined && args.cmd !== undefined) return false;
  return isLookOnlyCommand(args.command ?? args.cmd);
}
