import { randomUUID } from 'node:crypto';
import { runGitCommand } from '../git-fs/runner.js';

export type ObservationMeasurementBasis = 'new-observation-name' | 'existing-observation-fields' | 'no-observation';

type ObservationCall = { name: string; payloadKeys: Set<string> };
type DiffSourcePair = { path: string | undefined; before: string[]; after: string[] };

function isRuntimeSourcePath(path: string | undefined): boolean {
  if (path === undefined || !/\.[cm]?[jt]sx?$/i.test(path)) return false;
  return !/(?:^|\/)(?:__fixtures__|fixtures|__snapshots__|snapshots?|test|tests|docs?|reports?|generated|dist|build|coverage)(?:\/|$)|\.(?:test|spec|snap|fixture)\.[cm]?[jt]sx?$/i.test(path);
}

function diffSourcePairs(diff: string): DiffSourcePair[] {
  const pairs: DiffSourcePair[] = [];
  let pair: DiffSourcePair = { path: undefined, before: [], after: [] };
  const finishPair = (): void => {
    if (pair.before.length || pair.after.length) pairs.push(pair);
  };
  for (const line of diff.split(/\r?\n/)) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      finishPair();
      pair = { path: header[2], before: [], after: [] };
      continue;
    }
    const afterPath = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
    if (afterPath) {
      if (afterPath[1] !== '/dev/null') pair.path = afterPath[1];
      continue;
    }
    if (/^(?:--- |@@|index |new file mode |deleted file mode |similarity index |rename (?:from|to) )/.test(line)) continue;
    if (line.startsWith('+')) pair.after.push(line.slice(1));
    else if (line.startsWith('-')) pair.before.push(line.slice(1));
    else if (line.startsWith(' ')) {
      pair.before.push(line.slice(1));
      pair.after.push(line.slice(1));
    }
  }
  finishPair();
  return pairs;
}

function skipSourceTrivia(source: string, from: number): number {
  let index = from;
  while (index < source.length) {
    if (/\s/.test(source[index]!)) {
      index += 1;
      continue;
    }
    if (source.startsWith('//', index)) {
      index = source.indexOf('\n', index + 2);
      return index < 0 ? source.length : skipSourceTrivia(source, index + 1);
    }
    if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    break;
  }
  return index;
}

type QuotedScan = { value: string | undefined; end: number; expressions: string[] };

function scanTemplateExpression(source: string, from: number): { expression: string; end: number } | undefined {
  let depth = 1;
  for (let index = from; index < source.length; index += 1) {
    const quoted = scanQuoted(source, index);
    if (quoted) {
      index = quoted.end - 1;
      continue;
    }
    if (source.startsWith('//', index)) {
      const end = source.indexOf('\n', index + 2);
      index = end < 0 ? source.length : end;
      continue;
    }
    if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}' && --depth === 0) {
      return { expression: source.slice(from, index), end: index + 1 };
    }
  }
  return undefined;
}

function scanQuoted(source: string, from: number): QuotedScan | undefined {
  const quote = source[from];
  if (quote !== "'" && quote !== '"' && quote !== '`') return undefined;
  let value = '';
  const expressions: string[] = [];
  for (let index = from + 1; index < source.length; index += 1) {
    const char = source[index]!;
    if (char === '\\') {
      if (index + 1 < source.length) value += source[++index]!;
      continue;
    }
    if (char === quote) return { value: expressions.length ? undefined : value, end: index + 1, expressions };
    if (quote === '`' && char === '$' && source[index + 1] === '{') {
      const parsed = scanTemplateExpression(source, index + 2);
      if (!parsed) return undefined;
      expressions.push(parsed.expression);
      index = parsed.end - 1;
      continue;
    }
    value += char;
  }
  return undefined;
}

function callArguments(source: string, openParen: number): { args: string[]; end: number } | undefined {
  const args: string[] = [];
  let start = openParen + 1;
  const stack = ['('];
  for (let index = start; index < source.length; index += 1) {
    const quoted = scanQuoted(source, index);
    if (quoted) {
      index = quoted.end - 1;
      continue;
    }
    if (source.startsWith('//', index)) {
      const end = source.indexOf('\n', index + 2);
      index = end < 0 ? source.length : end;
      continue;
    }
    if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    const char = source[index]!;
    if (char === '(' || char === '{' || char === '[') stack.push(char);
    else if (char === ')' || char === '}' || char === ']') {
      const expected = char === ')' ? '(' : char === '}' ? '{' : '[';
      if (stack.at(-1) !== expected) return undefined;
      stack.pop();
      if (!stack.length) {
        args.push(source.slice(start, index).trim());
        return { args, end: index + 1 };
      }
    } else if (char === ',' && stack.length === 1) {
      args.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  return undefined;
}

function objectPayloadKeys(source: string): Set<string> {
  const keys = new Set<string>();
  let index = skipSourceTrivia(source, 0);
  if (source[index] !== '{') return keys;
  let depth = 0;
  while (index < source.length) {
    const quoted = scanQuoted(source, index);
    if (quoted) {
      if (quoted.value !== undefined && depth === 1 && source[skipSourceTrivia(source, quoted.end)] === ':') keys.add(quoted.value);
      index = quoted.end;
      continue;
    }
    if (source.startsWith('//', index) || source.startsWith('/*', index)) {
      index = skipSourceTrivia(source, index);
      continue;
    }
    const char = source[index]!;
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    else if (depth === 1 && /[A-Za-z_$]/.test(char)) {
      const identifier = /^[A-Za-z_$][\w$]*/.exec(source.slice(index))?.[0];
      if (identifier) {
        const end = index + identifier.length;
        if (source[skipSourceTrivia(source, end)] === ':') keys.add(identifier);
        index = end;
        continue;
      }
    }
    index += 1;
  }
  return keys;
}

function observationCalls(source: string): ObservationCall[] {
  const calls: ObservationCall[] = [];
  for (let index = 0; index < source.length;) {
    const next = skipSourceTrivia(source, index);
    if (next !== index) {
      index = next;
      continue;
    }
    const quoted = scanQuoted(source, index);
    if (quoted) {
      for (const expression of quoted.expressions) calls.push(...observationCalls(expression));
      index = quoted.end;
      continue;
    }
    const callee = /^(?:debug\.log|observe[A-Za-z0-9_]*)\b/.exec(source.slice(index))?.[0];
    if (!callee) {
      index += 1;
      continue;
    }
    const openParen = skipSourceTrivia(source, index + callee.length);
    if (source[openParen] !== '(') {
      index += callee.length;
      continue;
    }
    const parsed = callArguments(source, openParen);
    if (!parsed) {
      index += callee.length;
      continue;
    }
    const nameIndex = callee === 'debug.log' ? 1 : 0;
    const name = scanQuoted(parsed.args[nameIndex] ?? '', 0)?.value;
    if (name !== undefined) {
      const category = callee === 'debug.log' ? scanQuoted(parsed.args[0] ?? '', 0)?.value : undefined;
      const payloadIndex = callee === 'debug.log' ? 2 : 1;
      calls.push({ name: `${callee}:${category ?? ''}:${name}`, payloadKeys: objectPayloadKeys(parsed.args[payloadIndex] ?? '') });
    }
    for (const arg of parsed.args) calls.push(...observationCalls(arg));
    index = parsed.end;
  }
  return calls;
}

function callsByName(calls: readonly ObservationCall[]): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const call of calls) {
    const keys = result.get(call.name) ?? new Set<string>();
    for (const key of call.payloadKeys) keys.add(key);
    result.set(call.name, keys);
  }
  return result;
}

/** A literal runtime observation absent from the complete baseline name set is new; otherwise any added
 * call or top-level payload property on a baseline name counts as an existing-observation field extension. */
export function classifyObservationMeasurement(diff: string, baselineSource = ''): ObservationMeasurementBasis {
  const pairs = diffSourcePairs(diff).filter((pair) => isRuntimeSourcePath(pair.path));
  const baselineCalls = callsByName(observationCalls(baselineSource));
  for (const pair of pairs) {
    for (const call of observationCalls(pair.before.join('\n'))) {
      const keys = baselineCalls.get(call.name) ?? new Set<string>();
      for (const key of call.payloadKeys) keys.add(key);
      baselineCalls.set(call.name, keys);
    }
  }

  let existingObservationExtended = false;
  for (const pair of pairs) {
    const before = callsByName(observationCalls(pair.before.join('\n')));
    const after = callsByName(observationCalls(pair.after.join('\n')));
    for (const [name, afterKeys] of after) {
      if (!baselineCalls.has(name)) return 'new-observation-name';
      const beforeKeys = before.get(name);
      if (!beforeKeys || [...afterKeys].some((key) => !beforeKeys.has(key))) existingObservationExtended = true;
    }
  }
  return existingObservationExtended ? 'existing-observation-fields' : 'no-observation';
}

export function baselineObservationSource(cwd: string, base: string): string | undefined {
  const matching = runGitCommand(cwd, [
    '-c', 'core.quotePath=false', 'grep', '-l', '-I', '-E', '(debug[.]log|observe[A-Za-z0-9_]*)', base, '--',
    '*.ts', '*.tsx', '*.mts', '*.mtsx', '*.cts', '*.ctsx', '*.js', '*.jsx', '*.mjs', '*.cjs',
  ], { encoding: 'utf8' });
  if (matching.status !== 0 && matching.status !== 1) return undefined;
  const paths = matching.stdout.split(/\r?\n/).filter(Boolean)
    .map((matched) => matched.startsWith(`${base}:`) ? matched.slice(base.length + 1) : matched).filter(isRuntimeSourcePath);
  if (!paths.length) return '';
  // OBSERVATION-BASELINE-ONE-READ: one `git show` per file took 7–10 minutes of every goal (thousands of processes). One process reads them all.
  // The mark is random, so no file can hold it; a missing file prints no mark and is unreadable, as a failed `git show` was.
  const mark = `--${randomUUID()}--`;
  const shown = runGitCommand(cwd, ['cat-file', `--batch=${mark}%(objecttype)`],
    { input: paths.map((path) => `${base}:${path}\n`).join(''), encoding: 'utf8' });
  const parts = shown.stdout.split(mark).slice(1);
  if (shown.status !== 0 || parts.length !== paths.length || parts.some((part) => !part.startsWith('blob\n') || !part.endsWith('\n'))) return undefined;
  return parts.map((part) => part.slice('blob\n'.length, -1)).join('\n');
}
