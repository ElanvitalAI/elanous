// Keep service-owned configuration verbatim; reject formats we cannot safely interpret.
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { TelegramServiceFile } from './telegram-service.js';

type Node = Record<string, unknown>;
// SEC2 stays: a bot token written into a definition by hand in an emergency is not carried into the new one; the owner-only backup has it.
const BOT_TOKEN = /\d{6,}:[\w-]{20,}/;
const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, parseTagValue: false, trimValues: false });
function children(node: Node, key: string): Node[] {
  const value = node[key];
  if (!Array.isArray(value)) throw new Error(`cannot preserve ${key}`);
  return (value as Node[]).filter(n => key === 'string' || key === 'key' || !('#text' in n && !String(n['#text']).trim()));
}
function stringValue(node: Node, key: string): string {
  const value = children(node, key);
  if (value.some(n => !('#text' in n))) throw new Error(`cannot preserve ${key}`);
  return value.map(n => String(n['#text'])).join('');
}
function pairMap(nodes: Node[]): Map<string, Node> {
  const result = new Map<string, Node>();
  for (let i = 0; i < nodes.length; i += 2) {
    if (!nodes[i] || !nodes[i + 1] || !('key' in nodes[i]!)) throw new Error('cannot preserve plist dictionary');
    const key = stringValue(nodes[i]!, 'key');
    if (result.has(key)) throw new Error(`cannot preserve duplicate plist key ${key}`);
    result.set(key, nodes[i + 1]!);
  }
  return result;
}
function globalArgs(args: string[]): string[] {
  const positions = args.flatMap((v, i) => v === 'telegram' && args[i + 1] === 'run' ? [i] : []);
  if (positions.length !== 1) throw new Error('cannot identify telegram run and preceding arguments');
  const end = positions[0]!;
  const first = args.findIndex((v, i) => i < end && v.startsWith('-'));
  if (first < 0) {
    if (end < 1 || end > 2) throw new Error('cannot identify service executable and arguments');
    return [];
  }
  if (first === 0 || first > 2 || (first === 1 && /^(bun|node|nodejs)$/.test(args[0]!.split('/').pop()!))) {
    throw new Error('cannot identify service executable and arguments');
  }
  return args.slice(first, end);
}
function xml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function preservePlist(fresh: string, old: string): string {
  if (XMLValidator.validate(old) !== true || /<!ENTITY|<\?xml-stylesheet/i.test(old)) throw new Error('cannot preserve malformed or unsupported plist');
  const doc = parser.parse(old) as Node[];
  const plist = doc.find(n => 'plist' in n);
  if (!plist) throw new Error('cannot preserve plist');
  const roots = children(plist, 'plist');
  if (roots.length !== 1 || !('dict' in roots[0]!)) throw new Error('cannot preserve plist root');
  const dict = pairMap(children(roots[0]!, 'dict'));
  const command = dict.get('ProgramArguments');
  if (!command) throw new Error('cannot preserve ProgramArguments');
  const args = children(command, 'array').map(n => stringValue(n, 'string'));
  const globals = globalArgs(args);
  const env = dict.get('EnvironmentVariables');
  let envBlock = '';
  if (env) {
    const entries = [...pairMap(children(env, 'dict'))].map(([k, v]) => [k, stringValue(v, 'string')] as const).filter(([, v]) => !BOT_TOKEN.test(v));
    if (entries.length) envBlock = '  <key>EnvironmentVariables</key>\n  <dict>\n' + entries.map(([k, v]) =>
      `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join('\n') + '\n  </dict>\n';
  }
  const marker = '    <string>telegram</string>\n';
  if (!fresh.includes(marker)) throw new Error('cannot preserve ProgramArguments in new plist');
  return fresh.replace(marker, globals.map(v => `    <string>${xml(v)}</string>\n`).join('') + marker)
    .replace('</dict>\n</plist>', `${envBlock}</dict>\n</plist>`);
}
// Tokenize enough of systemd.exec(5) to retain the exact original arguments. Reject
// escapes rather than interpreting them incorrectly; raw Environment lines are copied.
function words(line: string): { value: string; raw: string }[] {
  const out: { value: string; raw: string }[] = [];
  const re = /(?:[^\s"'\\]+|"[^"\\]*"|'[^'\\]*')+/gy;
  let i = 0;
  while (i < line.length) {
    while (/\s/.test(line[i] ?? '') && i < line.length) i++;
    if (i === line.length) break;
    re.lastIndex = i;
    const match = re.exec(line);
    if (!match) throw new Error('cannot preserve escaped or malformed ExecStart arguments');
    const raw = match[0];
    out.push({ raw, value: raw.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b) });
    i = re.lastIndex;
  }
  return out;
}
function preserveSystemd(fresh: string, old: string): string {
  let section = '';
  const exec: string[] = [], env: string[] = [];
  for (const line of old.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^\[.*\]$/.test(trimmed)) { section = trimmed; continue; }
    if (section !== '[Service]' || !trimmed || /^[#;]/.test(trimmed)) continue;
    if (/\\\s*$/.test(line)) throw new Error('cannot preserve continued systemd settings');
    const match = /^([^=\s]+)\s*=(.*)$/.exec(trimmed);
    if (!match) throw new Error('cannot preserve malformed systemd setting');
    if (['EnvironmentFile', 'PassEnvironment', 'UnsetEnvironment'].includes(match[1]!)) throw new Error(`cannot preserve ${match[1]}`);
    if (match[1] === 'Environment') {
      if (!BOT_TOKEN.test(line)) env.push(line);
      else if (words(match[2]!).length > 1) throw new Error('cannot preserve an Environment line that also holds a bot token');
    }
    if (match[1] === 'ExecStart') exec.push(match[2]!);
  }
  if (exec.length !== 1) throw new Error('cannot preserve ExecStart');
  const tokens = words(exec[0]!);
  const globals = globalArgs(tokens.map(t => t.value));
  const start = tokens.findIndex(t => t.value.startsWith('-'));
  const raw = globals.length ? tokens.slice(start, start + globals.length).map(t => t.raw).join(' ') + ' ' : '';
  const marker = ' telegram run';
  if (!fresh.includes(marker)) throw new Error('cannot preserve ExecStart in new unit');
  return fresh.replace(marker, ` ${raw}telegram run`).replace('\n[Install]', `${env.length ? '\n' + env.join('\n') : ''}\n[Install]`);
}

export function prepareTelegramService(file: TelegramServiceFile, readFile: (path: string) => string): TelegramServiceFile {
  let old: string;
  try { old = readFile(file.path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return file;
    throw new Error(`cannot read existing service definition; cannot keep arguments or environment: ${(error as Error).message}`);
  }
  try {
    return { ...file, content: file.platform === 'darwin' ? preservePlist(file.content, old) : preserveSystemd(file.content, old) };
  } catch (error) {
    throw new Error(`cannot keep existing service arguments or environment: ${(error as Error).message}`);
  }
}
