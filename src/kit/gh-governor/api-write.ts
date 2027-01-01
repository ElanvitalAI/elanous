// SUBAGENT-WRITES-STAY-IN-CAPSULE: what a `gh api` call in a shell command would do, read the way gh itself reads its arguments.
// gh sends GET when nothing else is said, POST as soon as a field or a body is given, and the named method wherever the option stands.
// 세 얼굴: 관측 = the sentence says what was seen / 판단 근거 = gh's own rules, not the order of the words / 수복과 인계 = the caller refuses and names it
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'eval']);
const LEAD_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!']);
const FIELD_SHORT = 'fF', VALUE_SHORT = 'XHqtp', FIELD_LONG = new Set(['--field', '--raw-field']);
const VALUE_LONG = new Set(['--method', '--input', '--header', '--jq', '--template', '--preview', '--cache', '--hostname', ...FIELD_LONG]);

interface Word { readonly text: string; /** a part of it is known only when the command runs */ readonly open: boolean }
interface Read { readonly segments: Word[][]; /** commands inside `$(…)` and backquotes, and what a shell reads from its input */ readonly inner: string[] }

/** The end of `$(…)`: `at` is the first character inside. */
function closing(text: string, at: number): number {
  let depth = 1, quote = '';
  for (let i = at; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\' && quote !== "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** The words of a command, segment by segment. Comments are left out, and the text of a here-document is a command only when a shell reads it. */
function read(command: string): Read {
  const segments: Word[][] = [[]], inner: string[] = [], heres: { end: string; tabs: boolean; quoted: boolean; owner: Word[] }[] = [];
  let text = '', any = false, open = false, quoted = false, here: '' | '<<' | '<<-' = '';
  const word = (): void => {
    if (any) {
      if (here) heres.push({ end: text, tabs: here === '<<-', quoted, owner: segments.at(-1)! }); else segments.at(-1)!.push({ text, open });
      here = '';
    }
    text = ''; any = false; open = false; quoted = false;
  };
  const cut = (): void => { word(); if (segments.at(-1)!.length) segments.push([]); };
  /** `$(…)`, backquotes and `$name` at `i`: where they end. */
  const dollar = (s: string, i: number): number => {
    open = true; any = true;
    if (s[i] === '`') { let end = i + 1; while (end < s.length && s[end] !== '`') end += s[end] === '\\' ? 2 : 1; inner.push(s.slice(i + 1, end)); return end; }
    if (s[i + 1] === '(') { const end = closing(s, i + 2); inner.push(s.slice(i + 2, end)); return end; }
    return i;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === '\\') { if (command[i + 1] === '\n') i++; else if (i + 1 < command.length) { text += command[++i]!; any = true; } continue; }
    if (c === "'") { const end = command.indexOf("'", i + 1), stop = end < 0 ? command.length : end; text += command.slice(i + 1, stop); any = true; quoted = true; i = stop; continue; }
    if (c === '"') {
      any = true; quoted = true;
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === '\\' && /["\\$`\n]/u.test(command[i + 1] ?? '')) { if (command[++i] !== '\n') text += command[i]!; } else if (command[i] === '$' || command[i] === '`') { const end = dollar(command, i); text += command[i]!; i = end; } else text += command[i]!;
      }
      continue;
    }
    if (c === '$' || c === '`') { const end = dollar(command, i); text += c; i = end; continue; }
    if (c === '#' && !any) { while (i + 1 < command.length && command[i + 1] !== '\n') i++; continue; }
    if (c === '<' && command[i + 1] === '<' && command[i + 2] !== '<') { word(); here = command[i + 2] === '-' ? '<<-' : '<<'; i += here.length - 1; continue; }
    if (c === '\n') {
      word();
      for (const h of heres.splice(0)) {
        const lines: string[] = [];
        while (i + 1 < command.length) {
          const end = command.indexOf('\n', i + 1), stop = end < 0 ? command.length : end, line = command.slice(i + 1, stop); i = stop;
          if ((h.tabs ? line.replace(/^\t+/u, '') : line) === h.end) break;
          lines.push(line);
        }
        const body = lines.join('\n');
        if (h.owner.some(w => SHELLS.has(base(w.text)))) inner.push(body);
        else if (!h.quoted) for (let k = 0; k < body.length; k++) if (body[k] === '\\') k++; else if (body[k] === '`' || body[k] === '$' && body[k + 1] === '(') k = dollar(body, k);
        text = ''; any = false; open = false;
      }
      cut(); continue;
    }
    if (/[ \t]/u.test(c)) { word(); continue; }
    if (/[;|&()]/u.test(c) || (c === '{' || c === '}') && !any && /[\s;]|$/u.test(command[i + 1] ?? '')) { cut(); continue; }
    if (c === '<' || c === '>') { word(); continue; }
    text += c; any = true;
  }
  word();
  return { segments, inner };
}
const base = (word: string): string => word.slice(word.lastIndexOf('/') + 1);
const isEnvAssign = (word: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/u.test(word);

function skipFlags(words: readonly Word[], start: number, takesArg: RegExp, allowEnv = false): number {
  let i = start;
  while (i < words.length) {
    const t = words[i]!.text;
    if (t === '--') return i + 1;
    if (allowEnv && isEnvAssign(t)) { i++; continue; }
    if (!t.startsWith('-')) break;
    i += takesArg.test(t) ? 2 : 1;
  }
  return i;
}

/** Index of the executed command in a segment, skipping leading keywords, env assignments, and wrappers; -1 when none executes. */
function commandHeadIndex(words: readonly Word[]): number {
  let i = 0;
  while (i < words.length) {
    const t = words[i]!.text;
    if (LEAD_KEYWORDS.has(t) || isEnvAssign(t)) { i++; continue; }
    const cmd = base(t);
    if (cmd === 'time') { i = skipFlags(words, i + 1, /$^/u); continue; }
    if (cmd === 'nohup' || cmd === 'setsid') { i = skipFlags(words, i + 1, /$^/u); continue; }
    if (cmd === 'command') {
      let k = i + 1;
      while (k < words.length && words[k]!.text.startsWith('-')) {
        const flag = words[k]!.text;
        if (flag === '--') { k++; break; }
        if (/[vV]/u.test(flag)) return -1;
        k++;
      }
      i = k; continue;
    }
    if (cmd === 'exec') { i = skipFlags(words, i + 1, /^-a$/u); continue; }
    if (cmd === 'env') { i = skipFlags(words, i + 1, /^(?:-[uCS]|--(?:unset|chdir|split-string))$/u, true); continue; }
    if (cmd === 'timeout') { i = skipFlags(words, i + 1, /^(?:-[ks]|--(?:kill-after|signal))$/u) + 1; continue; }
    if (cmd === 'nice') { i = skipFlags(words, i + 1, /^(?:-n|--adjustment)$/u); continue; }
    if (cmd === 'stdbuf') { i = skipFlags(words, i + 1, /^(?:-[ioe]|--(?:input|output|error))$/u); continue; }
    if (cmd === 'ionice') { i = skipFlags(words, i + 1, /^(?:-[cn]|--(?:class|classdata))$/u); continue; }
    if (cmd === 'sudo') { i = skipFlags(words, i + 1, /^-[ughprtCDRTU]$/u, true); continue; }
    if (cmd === 'xargs') { i = skipFlags(words, i + 1, /^-[adEILnPs]$/u); continue; }
    return i;
  }
  return -1;
}

/** The arguments behind `gh api` when `gh` is the executed command, or null. */
function apiArgs(words: readonly Word[], head: number): readonly Word[] | null {
  if (base(words[head]!.text) !== 'gh') return null;
  let k = head + 1;
  while (k < words.length && words[k]!.text.startsWith('-')) k += /^(-R|--repo|--hostname)$/u.test(words[k]!.text) ? 2 : 1;
  return words[k]?.text === 'api' ? words.slice(k + 1) : null;
}

function writes(args: readonly Word[]): string | null {
  let method: Word | undefined, input = false, endpoint: Word | undefined, only = false;
  const fields: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!, t = w.text, next = (): Word => args[++i] ?? { text: '', open: true };
    if (only || !t.startsWith('-') || t === '-') { endpoint ??= w; continue; }
    if (t === '--') { only = true; continue; }
    if (t.startsWith('--')) {
      const eq = t.indexOf('='), name = eq < 0 ? t : t.slice(0, eq);
      if (!VALUE_LONG.has(name)) continue;
      const value = eq < 0 ? next() : { text: t.slice(eq + 1), open: w.open };
      if (name === '--method') method = value; else if (name === '--input') input = true; else if (FIELD_LONG.has(name)) fields.push(value);
      continue;
    }
    // Short options may stand together; the first one that takes a value takes the rest of the word, or the next word.
    for (let k = 1; k < t.length; k++) {
      if (!FIELD_SHORT.includes(t[k]!) && !VALUE_SHORT.includes(t[k]!)) continue;
      const rest = t.slice(k + 1).replace(/^=/u, ''), value = t.length > k + 1 ? { text: rest, open: w.open } : next();
      if (t[k] === 'X') method = value; else if (FIELD_SHORT.includes(t[k]!)) fields.push(value);
      break;
    }
  }
  if (method && (method.open || !method.text)) return 'its method is known only when it runs';
  const asked = method?.text.toUpperCase(), sent = asked ?? (input || fields.length ? 'POST' : 'GET');
  if (sent === 'GET') return null;
  // GraphQL is always sent as POST. A question that stands here and changes nothing is reading.
  if (endpoint && /^\/?graphql$/u.test(endpoint.text) && sent === 'POST') {
    const query = fields.filter(f => /^query=/u.test(f.text));
    if (input || query.length !== 1 || query[0]!.open || query[0]!.text.startsWith('query=@')) return 'its GraphQL question cannot be read here';
    return /\bmutation\b/iu.test(query[0]!.text) ? 'a GraphQL mutation' : null;
  }
  return sent;
}

/** Why the command writes to GitHub through `gh api`, or null when it only reads, or calls no `gh api`. */
export function ghApiWrite(command: string, depth = 0): string | null {
  if (!/api/u.test(command.replace(/["'\\\n]/gu, ''))) return null;
  if (depth > 5) return 'a command nested too deep to be read'; // not-policy: nobody nests this deep by hand
  const { segments, inner } = read(command);
  for (const words of segments) {
    const head = commandHeadIndex(words);
    if (head < 0) continue;
    const args = apiArgs(words, head), why = args && writes(args);
    if (why) return why;
    if (SHELLS.has(base(words[head]!.text))) inner.push(...words.slice(head + 1).filter(w => /\s/u.test(w.text)).map(w => w.text));
  }
  for (const part of inner) { const why = ghApiWrite(part, depth + 1); if (why) return why; }
  return null;
}
