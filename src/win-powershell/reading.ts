// WIN-POWERSHELL-TOOL-ASKS-LIKE-BASH — what a PowerShell script does, as far as it says so itself. PowerShell is another language than the shell
// the other readers know, so none of them may read it.
//
// A positive list decides, never a list of dangerous words: a script whose every part is one of these commands, with these parameters and plain words,
// only looks. It is then written out again with full names and quoted words, and THAT text runs: what was read is what runs, whatever a sign may mean
// to PowerShell that this reader does not know. Everything else is asked about: a variable, a bracket, a call by «&», a file written, another program,
// a name that is not on the list. Pure: the page of the chat reads it too.

type Kind = 'path' | 'read' | 'text' | 'names' | 'count' | 'switch' | RegExp;
interface Look {
  readonly name: string; readonly from: 'Management' | 'Utility';
  /** Its parameters; `=Other` is a second name of one. */
  readonly takes: Readonly<Record<string, Kind | `=${string}`>>;
  /** Which parameters words without a name stand for, in this order. */
  readonly places?: readonly string[];
  /** Stands behind a «|»: it takes objects, or only the text of a file named before it. */
  readonly after?: 'any' | 'text';
  /** Without one of these it would wait for an answer, or look at more than was named. */
  readonly needs?: readonly string[];
}

const ENCODING = /^(ascii|utf8|utf8BOM|utf8NoBOM|unicode|bigendianunicode|utf32|oem|default)$/iu;
const FILES = { Path: 'path', LiteralPath: 'path' } as const, READS = { Path: 'read', LiteralPath: 'read' } as const;
const SHOWS = { Property: 'names', AutoSize: 'switch', Wrap: 'switch' } as const;
const LOOKS: Readonly<Record<string, Look>> = Object.fromEntries(([
  { name: 'Get-ChildItem', from: 'Management', places: ['Path', 'Filter'],
    takes: { ...FILES, Filter: 'text', Include: 'names', Exclude: 'names', Depth: 'count', Recurse: 'switch', Force: 'switch', File: 'switch', Directory: 'switch', Name: 'switch', Hidden: 'switch', ReadOnly: 'switch', System: 'switch' } },
  { name: 'Get-Content', from: 'Management', places: ['Path'], needs: ['Path', 'LiteralPath'],
    takes: { ...READS, TotalCount: 'count', Head: '=TotalCount', First: '=TotalCount', Tail: 'count', Last: '=Tail', Raw: 'switch', Encoding: ENCODING } },
  { name: 'Get-Item', from: 'Management', places: ['Path'], needs: ['Path', 'LiteralPath'], takes: { ...FILES, Force: 'switch' } },
  { name: 'Get-ItemProperty', from: 'Management', places: ['Path', 'Name'], needs: ['Path', 'LiteralPath'], takes: { ...FILES, Name: 'names' } },
  { name: 'Test-Path', from: 'Management', places: ['Path'], needs: ['Path', 'LiteralPath'], takes: { ...FILES, PathType: /^(any|container|leaf)$/iu } },
  { name: 'Resolve-Path', from: 'Management', places: ['Path'], needs: ['Path', 'LiteralPath'], takes: { ...FILES, Relative: 'switch' } },
  { name: 'Get-Location', from: 'Management', takes: {} },
  { name: 'Get-PSDrive', from: 'Management', places: ['Name'], takes: { Name: 'names', PSProvider: /^filesystem$/iu } },
  { name: 'Get-Process', from: 'Management', places: ['Name'], takes: { Name: 'names', Id: 'count' } },
  { name: 'Get-Service', from: 'Management', places: ['Name'], takes: { Name: 'names', DisplayName: 'names' } },
  { name: 'Get-ComputerInfo', from: 'Management', places: ['Property'], takes: { Property: 'names' } },
  { name: 'Get-Date', from: 'Utility', takes: { Format: 'text', UFormat: 'text' } },
  { name: 'Get-FileHash', from: 'Utility', places: ['Path'], needs: ['Path', 'LiteralPath'], takes: { ...READS, Algorithm: /^(sha1|sha256|sha384|sha512|md5)$/iu } },
  { name: 'Write-Output', from: 'Utility', places: ['InputObject'], needs: ['InputObject'], takes: { InputObject: 'text' } },
  { name: 'Select-String', from: 'Utility', places: ['Pattern', 'Path'], needs: ['Path', 'LiteralPath'], after: 'text',
    takes: { Pattern: 'text', ...READS, SimpleMatch: 'switch', CaseSensitive: 'switch', AllMatches: 'switch', NotMatch: 'switch', List: 'switch', Quiet: 'switch', Context: 'count', Encoding: ENCODING } },
  { name: 'Measure-Object', from: 'Utility', places: ['Property'], after: 'any', takes: { Property: 'names', Line: 'switch', Word: 'switch', Character: 'switch', Sum: 'switch', Average: 'switch', Maximum: 'switch', Minimum: 'switch' } },
  { name: 'Select-Object', from: 'Utility', places: ['Property'], after: 'any', takes: { Property: 'names', ExpandProperty: 'names', First: 'count', Last: 'count', Skip: 'count', Unique: 'switch' } },
  { name: 'Sort-Object', from: 'Utility', places: ['Property'], after: 'any', takes: { Property: 'names', Descending: 'switch', Unique: 'switch' } },
  { name: 'Format-Table', from: 'Utility', places: ['Property'], after: 'any', takes: { ...SHOWS, HideTableHeaders: 'switch' } },
  { name: 'Format-List', from: 'Utility', places: ['Property'], after: 'any', takes: { Property: 'names' } },
] as Look[]).map((look) => [look.name.toLowerCase(), look]));

/** The short names people type. They stand for exactly these, whatever a profile or a module calls them, and only the full name runs. */
const SHORT: Readonly<Record<string, string>> = { ls: 'get-childitem', dir: 'get-childitem', gci: 'get-childitem', cat: 'get-content', type: 'get-content', gc: 'get-content', pwd: 'get-location' };
const ON_ERROR = /^(silentlycontinue|ignore|continue|stop)$/iu;

/** One argument: words with commas between them. */
interface Word { readonly parts: readonly string[]; readonly bare: boolean }
/** Pipelines, each a row of commands, each a row of arguments. Null for everything whose meaning is not written there. */
function commandsOf(script: string): Word[][][] | null {
  const all: Word[][][] = [[[]]];
  let parts: string[] = [], bare = true, open = false; // open: a word stands here, and a comma would lengthen it
  const end = (): void => { if (parts.length) all.at(-1)!.at(-1)!.push({ parts, bare }); parts = []; bare = true; open = false; };
  let comma = false;
  for (let rest = script.replace(/\r\n/gu, '\n').trim(); rest;) {
    const space = /^[ \t]+/u.exec(rest)?.[0];
    if (space) { rest = rest.slice(space.length); if (rest[0] !== ',' && !comma) end(); continue; }
    if (rest[0] === ',') { if (!open || comma) return null; comma = true; rest = rest.slice(1); continue; }
    if (/^[|;\n]/u.test(rest)) {
      if (comma) return null;
      end();
      if (rest[0] === '|') { if (!all.at(-1)!.at(-1)!.length) return null; all.at(-1)!.push([]); } else if (all.at(-1)!.length > 1 || all.at(-1)![0]!.length) all.push([[]]);
      rest = rest.slice(1); continue;
    }
    const word = /^(?:'([^'\p{C}‘’‚‛]*)'|"([^"$`\p{C}“”„‘’‚‛]*)"|([\p{L}\p{M}\p{N}_./\\:~+=%*?-]+))(?=[ \t\n,;|]|$)/u.exec(rest);
    if (!word || (open && !comma)) return null;
    parts.push((word[1] ?? word[2] ?? word[3])!); if (word[3] === undefined) bare = false;
    open = true; comma = false; rest = rest.slice(word[0].length);
  }
  if (comma) return null;
  end();
  if (all.length > 1 && all.at(-1)!.length === 1 && !all.at(-1)![0]!.length) all.pop();
  return all.some((line) => line.some((one) => !one.length)) ? null : all;
}

/** Places whose content is a key or a sign-in, or what a browser or Windows keeps for itself. */
const KEPT = /(^|\/)(\.(ssh|gnupg|aws|azure|kube|docker|netrc|npmrc|pgpass|git-credentials|elanous[\w-]*|claude|codex|gemini|config)|_netrc|user data|system volume information)(\/|$)|\.env\b|\.(pem|key|p12|pfx|ppk|kdbx|jks|rdp|vnc)$|id_(rsa|ed25519|ecdsa)|credential|secret|password|passwd|token|cookies|login data|logins\.json|key4\.db|appdata\/\w+\/elanous|\/microsoft\/(protect|vault|crypto|identitycache)|system32\/config|ntuser|consolehost_history|(^|\/)\.[^/]*[*?]/iu;
/** A file or folder of this computer that is named in full view. No other computer («\\server»), no other store («Env:», «HKLM:»), no device, no second name of a place. */
function plainPlace(path: string, reads: boolean): boolean {
  const place = path.replace(/\\/gu, '/'), names = place.replace(/^[a-z]:/iu, '').split('/');
  if (!path || path !== path.trim() || place.startsWith('//') || /:/u.test(place.replace(/^[a-z]:(?=\/|$)/iu, '')) || KEPT.test(place)) return false;
  if (names.some((name) => (/[. ]$/u.test(name) && name !== '.' && name !== '..') || /~\d/u.test(name) || /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)\d)(\.|$)/iu.test(name) || /[<>"|\p{C}[\]]/u.test(name))) return false;
  // «*» also takes the files whose name begins with a dot, where keys are kept: what is read by a star has an ending written out.
  return !reads || !/[*?]/u.test(place) || (/^[^*?]*$/u.test(names.slice(0, -1).join('/')) && /^[^*?]*\*[^*?]*\.[a-z0-9]+$/iu.test(names.at(-1)!));
}

const NAME = /^[\p{L}\p{M}\p{N}_.*? -]+$/u;
const fits = (kind: Kind, word: Word): boolean => kind instanceof RegExp ? word.parts.length === 1 && kind.test(word.parts[0]!)
  : kind === 'count' ? word.parts.length === 1 && word.bare && /^\d{1,9}$/u.test(word.parts[0]!)
    : kind === 'text' ? true
      : kind === 'names' ? word.parts.every((one) => NAME.test(one) && !/^(startinfo|environment\w*)$/iu.test(one))
        : word.parts.every((one) => plainPlace(one, kind === 'read'));
const quoted = (word: Word): string => word.parts.map((one) => (word.bare && /^\d{1,9}$/u.test(one) ? one : `'${one.replace(/['‘’‚‛]/gu, '$&$&')}'`)).join(',');

/** A command that reads texts and does not say in which signs: its files, and the command without them. */
export interface ReadsFiles { readonly paths: readonly string[]; readonly literal: boolean; readonly without: string }
interface Written { readonly text: string; readonly name: string; readonly reads?: ReadsFiles }
/** The command written out in full, or null when it is not one that only looks. */
function looking(words: readonly Word[], before: string | null): Written | null {
  const first = words[0]!, said = first.bare && first.parts.length === 1 ? first.parts[0]!.toLowerCase() : '', full = SHORT[said] ?? said;
  const look = Object.hasOwn(LOOKS, full) ? LOOKS[full]! : undefined;
  if (!look || (before !== null && (!look.after || (look.after === 'text' && before !== 'Get-Content')))) return null;
  const given = new Map<string, string>(), files = new Map<string, readonly string[]>(), places = [...look.places ?? []];
  const put = (name: string, kind: Kind, word: Word | undefined): boolean => {
    if (given.has(name)) return false;
    if (kind === 'switch') { given.set(name, ''); return true; }
    if (!word || !fits(kind, word)) return false;
    given.set(name, ` ${quoted(word)}`); if (kind === 'read') files.set(name, word.parts); return true;
  };
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!, param = word.bare && word.parts.length === 1 && /^-[a-z]+$/iu.test(word.parts[0]!) ? word.parts[0]!.slice(1).toLowerCase() : null;
    if (word.bare && word.parts.some((one) => one.startsWith('-')) && param === null) return null;
    if (param === null) {
      const place = places.find((name) => !given.has(name) && !(name === 'Path' && given.has('LiteralPath')));
      if (!place || !put(place, look.takes[place] as Kind, word)) return null;
      continue;
    }
    if (param === 'erroraction' || param === 'ea') { if (!put('ErrorAction', ON_ERROR, words[++i])) return null; continue; }
    let name = Object.keys(look.takes).find((one) => one.toLowerCase() === param), kind = name === undefined ? undefined : look.takes[name];
    if (typeof kind === 'string' && kind.startsWith('=')) { name = kind.slice(1); kind = look.takes[name]; }
    if (!name || !kind || !put(name, kind as Kind, kind === 'switch' ? undefined : words[++i])) return null;
  }
  if (before === null && ((look.after === 'any') || (look.needs && !look.needs.some((name) => given.has(name))))) return null;
  if (before !== null && (given.has('Path') || given.has('LiteralPath') || (look.after === 'text' && !given.has('Pattern')))) return null;
  // The module is named too: a command of the same name from another module cannot stand in for it.
  const inFull = (rows: readonly (readonly [string, string])[]): string => `Microsoft.PowerShell.${look.from}\\${look.name}${rows.map(([name, value]) => ` -${name}${value}`).join('')}`;
  const literal = files.has('LiteralPath'), paths = files.get('LiteralPath') ?? files.get('Path');
  return { name: look.name, text: inFull([...given]),
    ...(paths && 'Encoding' in look.takes && !given.has('Encoding') && files.size === 1 ? { reads: { paths, literal, without: inFull([...given].filter(([name]) => !files.has(name))) } } : {}) };
}

/** The script that runs instead when `script` only looks, and the names of its commands. Null: it has to be asked about. */
export function onlyLooks(script: unknown): { readonly script: string; readonly commands: readonly string[]; readonly lines: readonly (readonly Written[])[] } | null {
  if (typeof script !== 'string' || !script.trim() || script.length > 2_000) return null; // not-policy: a longer text is a script
  const lines: Written[][] = [], commands: string[] = [];
  for (const line of commandsOf(script) ?? []) {
    const out: Written[] = [];
    let before: string | null = null;
    for (const words of line) {
      const one = looking(words, before);
      if (!one) return null;
      out.push(one); commands.push(one.name); before = one.name;
    }
    lines.push(out);
  }
  return lines.length ? { script: lines.map((line) => line.map((one) => one.text).join(' | ')).join('\n'), commands, lines } : null;
}

/** The script that runs, as a person reads it. */
export const shownScript = (full: string): string => full.replace(/Microsoft\.PowerShell\.\w+\\/gu, '').replace(/\n/gu, '; ');

const DELETES = /^(remove-item|ri|rm|del|erase|rd|rmdir)$/iu;
const WRITES: Readonly<Record<string, { readonly path: string; readonly adds?: true; readonly values: readonly string[]; readonly switches: readonly string[] }>> = {
  'set-content': { path: 'path', values: ['value', 'encoding'], switches: ['force', 'nonewline'] },
  'out-file': { path: 'filepath', values: ['inputobject', 'encoding', 'width'], switches: ['force', 'nonewline', 'append', 'noclobber'] },
  'add-content': { path: 'path', adds: true, values: ['value', 'encoding'], switches: ['force', 'nonewline'] },
};
/** The one file a script deletes or writes, when the whole script is that one command in plain words (or plain text sent into it). Null: it is not said for certain. */
export type OneFile = { readonly does: 'deletes'; readonly path: string; readonly all: boolean } | { readonly does: 'writes'; readonly path: string; readonly adds: boolean };
export function oneFile(script: string): OneFile | null {
  const all = script.length > 20_000 ? null : commandsOf(script); // not-policy: nobody names a file in more
  if (!all || all.length !== 1 || all[0]!.length > 2) return null;
  const line = all[0]!, words = line.at(-1)!, head = words[0]!.bare && words[0]!.parts.length === 1 ? words[0]!.parts[0]!.toLowerCase() : '';
  const deletes = DELETES.test(head), writes = Object.hasOwn(WRITES, head) ? WRITES[head]! : undefined;
  if ((!deletes && !writes) || (deletes ? line.length > 1 : line.length > 1 && !looking(line[0]!, null))) return null;
  const values = writes?.values ?? [], switches = writes?.switches ?? ['recurse', 'force', 'verbose', 'confirm'], paths: Word[] = [];
  let recurse = false, append = writes?.adds === true, placed = 0;
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!, param = word.bare && word.parts.length === 1 && word.parts[0]!.startsWith('-') ? word.parts[0]!.slice(1).toLowerCase() : null;
    if (param === null) { placed += 1; if (placed === 1 && !paths.length) paths.push(word); else if (!writes || head === 'out-file' || placed > 2) return null; continue; }
    if (param === 'literalpath' || param === 'path' || (writes && param === writes.path)) { const path = words[++i]; if (!path || paths.length) return null; paths.push(path); continue; }
    if (param === 'erroraction' || param === 'ea' || values.includes(param)) { if (!words[++i]) return null; continue; }
    if (!switches.includes(param)) return null;
    if (param === 'recurse') recurse = true;
    if (param === 'append') append = true;
  }
  const path = paths.length === 1 && paths[0]!.parts.length === 1 ? paths[0]!.parts[0]! : '';
  if (!path || /[*?[\]\p{C}]|~\d/u.test(path) || /:/u.test(path.replace(/^[a-z]:(?=[\\/])/iu, '')) || /(^|[\\/])\.{0,2}[\\/]*$/u.test(path)) return null;
  return deletes ? { does: 'deletes', path, all: recurse } : { does: 'writes', path, adds: append };
}

/** Only for the sentence on the card, never for the decision: words that speak of another computer. */
export const namesAnotherComputer = (script: string): boolean => /https?:\/\/|(^|[^\\\w])\\\\[\w.-]+\\|\b(invoke-(webrequest|restmethod|command)|iwr|irm|curl|wget|start-bitstransfer|send-mailmessage|enter-pssession|new-pssession|ssh|scp|ftp|test-netconnection|test-connection)\b/iu.test(script);
