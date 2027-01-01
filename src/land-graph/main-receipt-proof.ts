import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import { mainPackScenes } from './main-pack-scenes.js';
/** Count source lines that make a scene reject an observed result. */
function sceneCheckLines(path: string, text: string): number | null {
  const ts = require('typescript') as typeof import('typescript');
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if ((source as import('typescript').SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length) return null;
  const helpers = new Set<string>();
  const failure = (node: import('typescript').Node): boolean => {
    if (ts.isThrowStatement(node)) return true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'push') return true;
    return ts.forEachChild(node, failure) === true;
  };
  const identify = (node: import('typescript').Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && node.parameters.length >= 2 && node.body && failure(node.body)) helpers.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) && node.initializer.parameters.length >= 2 && failure(node.initializer.body)) helpers.add(node.name.text);
    ts.forEachChild(node, identify);
  };
  identify(source);
  const lines = new Set<number>();
  const words = (node: import('typescript').Node | undefined) => !!node && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node));
  // A failure put on a list with its own text, and a named comparison of a helper that comes from another file.
  const written = (node: import('typescript').Node): boolean => ts.isCallExpression(node) && (
    ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text === 'push' && node.arguments.some(words)
      : ts.isIdentifier(node.expression) && node.arguments.length >= 3 && node.arguments.slice(0, 2).some(words));
  const visit = (node: import('typescript').Node): void => {
    if (written(node) || ts.isThrowStatement(node) || (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression) && node.expression.properties.some(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'ok' && p.initializer.kind === ts.SyntaxKind.FalseKeyword)) || (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === 'expect' || (node.arguments.length >= 2 && helpers.has(node.expression.text))))) lines.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines.size;
}

/** Read only immutable commits. Missing objects or unreadable provenance fail closed in the judge. */
export function readMainReceiptProof(git: import('../git-fs/smart-run.js').GitRun, pr: number, head: string,
  landing: string, measuredOn: string, later: (commit: string) => { title?: string; body?: string | null } | undefined,
  options: { clock?: () => number; remainingMs?: () => number; onFailure?: (reason: string, command?: string) => void; cachedRead?: (args: readonly string[]) => import('../git-fs/smart-run.js').GitOut | undefined; saveRead?: (args: readonly string[], result: import('../git-fs/smart-run.js').GitOut, timeoutAllowed: boolean) => void } = {}): import('./receipt-rules.js').MainReceiptProof | null {
  try {
    if (![head, landing, measuredOn].every(s => /^[0-9a-f]{40}$/u.test(s))) return null;
    const policy = (withOpsValues('judging.yaml', parse(readFileSync(join(policiesDir(), 'judging.yaml'), 'utf8'))) as { main_receipt?: Record<string, unknown> } | null)?.main_receipt;
    const limit = (key: string, max: number): number => {
      const value = policy?.[key];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw new Error(`invalid main receipt limit: ${key}`);
      return value;
    };
    const readMs = limit('read_sec', 3600) * 1000, maxCalls = limit('calls', 5000), wholeLogMs = limit('whole_log_sec', 3600) * 1000;
    const clock = options.clock ?? (() => performance.now());
    let calls = 0, elapsedMs = 0;
    const tooLong = (command?: string) => {
      const budget = (options.remainingMs?.() ?? Infinity) <= 0;
      options.onFailure?.(budget ? 'main-receipt-budget' : 'main-receipt-read-too-long', budget ? undefined : command);
      throw new Error('main receipt reading was too long');
    };
    const read = (args: string[], capMs = Infinity, timeoutAllowed = false) => {
      const cached = options.cachedRead?.(args);
      if (cached) return cached;
      const command = `git ${args.join(' ')}`;
      const remaining = Math.min(readMs - elapsedMs, options.remainingMs?.() ?? Infinity);
      if (calls >= maxCalls || remaining <= 0) return tooLong();
      calls++;
      const started = clock();
      const r = git(args, { timeoutMs: Math.max(1, Math.floor(Math.min(remaining, capMs))) });
      const durationMs = clock() - started;
      elapsedMs += durationMs;
      options.saveRead?.(args, r, timeoutAllowed && remaining >= capMs);
      // Name the command only when this single command used up the limit (not many short commands).
      const singleSlow = durationMs >= readMs / 2 || (r.timedOut && !timeoutAllowed && remaining > readMs / 2);
      if (elapsedMs >= readMs || (options.remainingMs?.() ?? Infinity) <= 0) return tooLong(singleSlow ? command : undefined);
      if (r.timedOut && timeoutAllowed) return r;
      if (r.timedOut) return tooLong(singleSlow ? command : undefined);
      if (r.status === null) throw new Error('main receipt read failed or was cut');
      return r;
    };
    const run = (args: string[]) => { const r = read(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout; };
    const ancestry = read(['merge-base', '--is-ancestor', landing, measuredOn]);
    if (ancestry.status !== 0 && ancestry.status !== 1) throw new Error(ancestry.stderr);
    const ancestor = ancestry.status === 0;
    if (!ancestor) return { pr, head, landing, measuredOn, ancestor: false, reverted: false, files: [] };
    const parseChanges = (text: string) => {
      if (text && !text.endsWith('\0')) throw new Error('cut name-status read');
      const fields = text.split('\0');
      const out: Array<{ status: string; old: string; path: string }> = [];
      for (let n = 0; n < fields.length - 1;) {
        const status = fields[n++]!, old = fields[n++]!;
        const path = /^[RC]/u.test(status) ? fields[n++]! : old;
        if (!/^[ACDMRTUXB][0-9]*$/u.test(status) || !old || !path) throw new Error('invalid name-status read');
        out.push({ status, old, path });
      }
      return out;
    };
    const changes = (from: string, to: string) => parseChanges(run(['diff', '--name-status', '-z', '-M', from, to]));
    const originals = changes(`${landing}^1`, landing);
    // Whole-tree history preserves moves across files. Its short slice leaves room for a pathspec
    // retry inside the same reading and collect-pass limits. Partial timeout output is discarded.
    const marker = '\0MAIN-RECEIPT\0';
    const logArgs = ['log', '--reverse', '--ancestry-path', '--diff-merges=first-parent', '-M', '--name-status', '-z',
      '--format=%x00MAIN-RECEIPT%x00%H%x00%B%x00', `${landing}..${measuredOn}`];
    const history = (raw: string) => {
      const records = raw.split(marker);
      if (records.shift() !== '') throw new Error('invalid history read');
      return records.map(record => {
        const end = record.indexOf('\0'), bodyEnd = record.indexOf('\0', end + 1);
        const commit = record.slice(0, end), body = record.slice(end + 1, bodyEnd);
        if (!/^[0-9a-f]{40}$/u.test(commit) || bodyEnd < 0) throw new Error('cut history read');
        const names = record.slice(bodyEnd + 1);
        if (!names.startsWith('\0')) throw new Error('cut history separator');
        return { commit, body, changes: parseChanges(names.replace(/^\0\n?/u, '')) };
      });
    };
    const whole = read(logArgs, wholeLogMs, true);
    const narrowed = whole.timedOut === true;
    let commits: ReturnType<typeof history>;
    let endpoints: ReturnType<typeof changes> = [];
    if (narrowed) {
      const names = new Set(originals.flatMap(c => [c.old, c.path]));
      if (!names.size) throw new Error('no known paths for narrowed history');
      // --follow accepts one file. A full-diff pathspec handles all known PR names in one read;
      // repeat only when that read reveals another rename name needed to follow the chain.
      for (;;) {
        const scoped = read([...logArgs, '--full-history', '--full-diff', '--', ...[...names].sort()]);
        if (scoped.status !== 0) throw new Error(scoped.stderr || 'narrowed history failed');
        commits = history(scoped.stdout);
        const size = names.size;
        for (const c of commits.flatMap(c => c.changes)) if (c.status.startsWith('R') && (names.has(c.old) || names.has(c.path))) {
          names.add(c.old); names.add(c.path);
        }
        if (names.size === size) break;
      }
      endpoints = changes(landing, measuredOn);
    } else {
      if (whole.status !== 0) throw new Error(whole.stderr || 'whole-tree history failed');
      commits = history(whole.stdout);
      if (landing !== measuredOn && !commits.some(c => c.commit === measuredOn)) throw new Error('cut history range');
    }
    const reverted = commits.some(c => [...c.body.matchAll(/reverts commit ([0-9a-f]{40})/gu)].some(m => m[1] === landing || m[1] === head));
    const existence = new Map<string, boolean>();
    const existsAt = (commit: string, path: string) => {
      const key = `${commit}:${path}`;
      if (existence.has(key)) return existence.get(key)!;
      const r = read(['cat-file', '-e', `${commit}:${path}`]);
      if (r.status === 0) { existence.set(key, true); return true; }
      if (r.status === 128 && /fatal: path '[^\n]*' does not exist in '[^\n]*'/u.test(r.stderr)) { existence.set(key, false); return false; }
      throw new Error(r.stderr || 'file existence read failed');
    };
    const patch = (from: string, to: string, path: string) => {
      const text = run(['diff', '--no-ext-diff', '--no-textconv', '--unified=0', from, to, '--', path]);
      const hunks: Array<{ removed: Array<{ line: number; text: string }>; added: Array<{ line: number; text: string }> }> = [];
      let old = 0, next = 0, h: typeof hunks[number] | undefined;
      for (const line of text.split('\n')) {
        const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
        if (m) { old = Number(m[1]); next = Number(m[2]); hunks.push(h = { removed: [], added: [] }); }
        else if (h && line.startsWith('-')) h.removed.push({ line: old++, text: line.slice(1).trim() });
        else if (h && line.startsWith('+')) h.added.push({ line: next++, text: line.slice(1).trim() });
        else if (h && line.startsWith(' ')) { old++; next++; }
      }
      return hunks;
    };
    // One line as git names it: its origin and its text. A line stays the same in most commits of a file, so all of them share one row,
    // and it is copied out of git's answer, because a piece of a string keeps the whole string in memory (12-29: 0.5 to 12.7 GB for one PR).
    interface Line { readonly token: string; readonly text: string; readonly raw: string }
    const known = new Map<string, Line>();
    const lineOf = (token: string, raw: string): Line => {
      const seen = known.get(token);
      if (seen?.raw === raw) return seen;
      const own = Buffer.from(raw).toString(), row = { token: Buffer.from(token).toString(), text: own.trim(), raw: own };
      known.set(row.token, row);
      return row;
    };
    const blamed = new Map<string, Map<number, Line>>();
    const blame = (commit: string, path: string) => {
      const key = `${commit}:${path}`;
      const cached = blamed.get(key); if (cached) return cached;
      const rows = new Map<number, Line>();
      let at = 0, token = '';
      // `--porcelain` describes each commit once, not at every line: the same lines and origins in a quarter of the text.
      for (const line of run(['blame', '-M1', '--porcelain', commit, '--', path]).split('\n')) {
        const m = /^([0-9a-f]{40}) (\d+) (\d+)(?: \d+)?$/u.exec(line);
        if (m) { token = `${m[1]}:${m[2]}`; at = Number(m[3]); }
        else if (line.startsWith('\t')) rows.set(at, lineOf(token, line.slice(1)));
      }
      blamed.set(key, rows);
      return rows;
    };
    const sourceAt = (commit: string, path: string) => [...blame(commit, path).values()].map(l => l.raw).join('\n'); // git answers in line order
    const protects = (s: string) => /\b(?:(?:test|it|describe)(?:\.[\w]+)*|expect)\s*\(/u.test(s);
    const testNameLines = (rows: ReadonlyMap<number, { text: string }>): Set<number> => {
      const source = [...rows.values()].map(r => r.text).join('\n');
      const lines = new Set<number>();
      let line = 1, counted = 0; // counted on from the match before: a copy of all text above each name took 12 GB for one long test file (12-29)
      for (const m of source.matchAll(/\b(?:test|it|describe)(?:\.(?:only|skip|todo|serial|concurrent))*\(\s*(['"`])/gu)) {
        const end = m.index! + m[0].length - 1;
        for (let at = source.indexOf('\n', counted); at !== -1 && at < end; at = source.indexOf('\n', at + 1)) { line++; counted = at + 1; }
        lines.add(line);
      }
      return lines;
    };
    // Parse statement boundaries rather than guessing them from punctuation on a changed line.
    // In particular, chained matchers and multiline expected values belong to the expect statement.
    const assertionLines = (rows: ReadonlyMap<number, { text: string }>): Set<number> => {
      const ts = require('typescript') as typeof import('typescript');
      const source = ts.createSourceFile('receipt.tsx', [...rows.values()].map(r => r.text).join('\n'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const lines = new Set<number>();
      const visit = (node: import('typescript').Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'expect') {
          let statement: import('typescript').Node = node;
          while (statement.parent && !ts.isStatement(statement) && !ts.isSourceFile(statement.parent)) statement = statement.parent;
          const first = source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1;
          const last = source.getLineAndCharacterOfPosition(statement.getEnd() - 1).line + 1;
          for (let line = first; line <= last; line++) lines.add(line);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return lines;
    };
    const product = (s: string) => !!s && !/^(?:#|\/\/|\/\*|\*|import\b|[{}()[\];,]+$)/u.test(s);
    const productCache = new Map<string, Set<number>>();
    const productLines = (commit: string, path: string): Set<number> => {
      const key = `${commit}:${path}`, hit = productCache.get(key);
      if (hit) return hit;
      let text = sourceAt(commit, path);
      if (/\.[cm]?[jt]sx?$/u.test(path)) {
        const ts = require('typescript') as typeof import('typescript');
        const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
        const spans = new Map<number, number>();
        const visit = (node: import('typescript').Node): void => {
          for (const range of [...ts.getLeadingCommentRanges(text, node.pos) ?? [], ...ts.getTrailingCommentRanges(text, node.end) ?? []]) spans.set(range.pos, range.end);
          if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) spans.set(node.getStart(source), node.end);
          ts.forEachChild(node, visit);
        };
        visit(source);
        let clean = '', cursor = 0;
        for (const [start, end] of [...spans].sort(([a], [b]) => a - b)) {
          if (end <= cursor) continue;
          const from = Math.max(cursor, start);
          clean += text.slice(cursor, from) + text.slice(from, end).replace(/[^\n]/gu, ' ');
          cursor = end;
        }
        text = clean + text.slice(cursor);
      }
      const lines = new Set<number>();
      text.split('\n').forEach((line, i) => { if (product(line.trim())) lines.add(i + 1); });
      productCache.set(key, lines);
      return lines;
    };
    const claimedMoves = new Set<string>();
    const files: import('./receipt-rules.js').MainFileProof[] = [];
    for (const original of originals) {
      const test = /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(original.path);
      if (!test && !/^(?:src|apps|bin|scripts)\//u.test(original.path)) continue;
      if (original.status === 'D') continue;
      const additions = patch(`${landing}^1`, landing, original.path).flatMap(h => h.added);
      const initial = blame(landing, original.path);
      const initialNames = testNameLines(initial);
      const initialAssertions = test ? assertionLines(initial) : new Set<number>();
      const initialProduct = test ? new Set<number>() : productLines(landing, original.path);
      const introduced = additions.filter(a => test ? protects(a.text) || initialNames.has(a.line) || initialAssertions.has(a.line) : initialProduct.has(a.line));
      const origins = new Map(introduced.map(a => [initial.get(a.line)?.token, a]));
      let currentPath = original.path;
      const history: Array<{ commit: string; before: string; after: string }> = [];
      for (const step of commits) {
        const before = currentPath;
        const touched = step.changes.filter(c => c.old === before || c.path === before);
        if (!touched.length) continue;
        const rename = touched.find(c => c.old === before && c.status.startsWith('R'));
        if (rename) currentPath = rename.path;
        history.push({ commit: step.commit, before, after: currentPath });
      }
      const endpointRename = endpoints.find(c => c.old === original.path && c.status.startsWith('R'));
      if (endpointRename && endpointRename.path !== currentPath) throw new Error('narrowed history cannot follow rename');
      const exists = existsAt(measuredOn, currentPath);
      const final = exists ? blame(measuredOn, currentPath) : new Map<number, { token: string; text: string }>();
      const pack = /^src\/ux-sim\/worlds\/packs\/.*\.yaml$/u.test(original.path);
      const ownScenes = pack ? mainPackScenes(sourceAt(landing, original.path), original.status === 'A' ? undefined : run(['show', `${landing}^1:${original.old}`])) : [];
      const finalScenes = new Set(pack && exists ? mainPackScenes(sourceAt(measuredOn, currentPath)) : []);
      const scenes = ownScenes.map(id => ({ id, exists: finalScenes.has(id) }));
      const kept = new Set([...final.values()].map(r => r.token));
      const lostLines: Array<{ line: number; text: string; replacement?: import('./receipt-rules.js').MainReplacement }> = [];
      if (!test) for (const a of introduced) {
        const token = initial.get(a.line)?.token;
        if (!token) throw new Error('missing introduced line provenance');
        if (kept.has(token)) continue;
        let replacement: import('./receipt-rules.js').MainReplacement | undefined, moved = false;
        for (const step of history) {
          if (!existsAt(`${step.commit}^1`, step.before)) continue;
          const before = blame(`${step.commit}^1`, step.before);
          if (![...before.values()].some(r => r.token === token)) continue;
          const after = existsAt(step.commit, step.after) ? blame(step.commit, step.after) : new Map<number, { token: string; text: string }>();
          if ([...after.values()].some(r => r.token === token)) continue;
          // Only the commit that actually removes this provenance can excuse its loss.
          const meta = later(step.commit);
          if (meta) replacement = { commit: step.commit, title: meta.title ?? '', body: meta.body ?? '' };
          const record = commits.find(c => c.commit === step.commit)!;
          for (const dest of record.changes) {
            if (dest.path === step.after || dest.status === 'D' || !existsAt(step.commit, dest.path)) continue;
            const candidates = [...blame(step.commit, dest.path).values()].filter(r => r.text === a.text && (r.token.startsWith(`${step.commit}:`) || r.token === token));
            if (!candidates.length) continue;
            let path = dest.path;
            for (const next of commits.slice(commits.indexOf(record) + 1)) {
              path = next.changes.find(c => c.old === path && c.status.startsWith('R'))?.path ?? path;
            }
            if (existsAt(measuredOn, path)) {
              const tokens = new Set([...blame(measuredOn, path).values()].map(r => r.token));
              const candidate = candidates.find(r => tokens.has(r.token) && !claimedMoves.has(`${path}:${r.token}`));
              if (candidate) { claimedMoves.add(`${path}:${candidate.token}`); moved = true; break; }
            }
          }
          break;
        }
        if (!moved) lostLines.push({ line: a.line, text: a.text, ...(replacement ? { replacement } : {}) });
      }
      const replacements = new Map<string, import('./receipt-rules.js').MainReplacement>();
      for (const step of test ? history : []) {
        const meta = later(step.commit);
        if (!meta || !exists) continue;
        if (!existsAt(`${step.commit}^1`, step.before) || !existsAt(step.commit, step.after)) continue;
        const before = blame(`${step.commit}^1`, step.before), after = blame(step.commit, step.after);
        const afterNames = testNameLines(after);
        const afterAssertions = test ? assertionLines(after) : new Set<number>();
        const afterProduct = test ? new Set<number>() : productLines(step.commit, step.after);
        for (const h of patch(`${step.commit}^1`, step.commit, step.after)) {
          const added = h.added.filter(a => (test ? protects(a.text) || afterNames.has(a.line) || afterAssertions.has(a.line) : afterProduct.has(a.line)) && kept.has(after.get(a.line)?.token ?? ''));
          if (!added.length) continue;
          for (const removed of h.removed) {
            const token = before.get(removed.line)?.token;
            if (token && origins.has(token) && (!test || added.some(a => /\bexpect\s*\(/u.test(a.text) === /\bexpect\s*\(/u.test(removed.text)))) {
              replacements.set(token, { commit: step.commit, title: meta.title ?? '', body: meta.body ?? '' });
            }
          }
        }
      }
      // Test names/assertions count with multiplicity: an identical older assertion cannot hide a removed new one.
      const counts = (rows: Iterable<{ text: string }>) => { const m = new Map<string, number>(); for (const r of rows) m.set(r.text, (m.get(r.text) ?? 0) + 1); return m; };
      const oldCounts = counts(initial.values()), nowCounts = counts(final.values());
      const lostAssertions: Array<{ text: string; replacement?: import('./receipt-rules.js').MainReplacement }> = [];
      if (test) for (const a of introduced) {
        const deficit = (oldCounts.get(a.text) ?? 0) - (nowCounts.get(a.text) ?? 0);
        if (deficit > 0) {
          oldCounts.set(a.text, (oldCounts.get(a.text) ?? 0) - 1);
          const replacement = replacements.get(initial.get(a.line)?.token ?? '');
          lostAssertions.push({ text: a.text, ...(replacement ? { replacement } : {}) });
        }
      }
      const isScene = !test && original.path.startsWith('src/ux-sim/sim-world/');
      const sceneChecks = isScene && exists && lostLines.length ? {
        landing: sceneCheckLines(original.path, sourceAt(landing, original.path)),
        main: sceneCheckLines(currentPath, sourceAt(measuredOn, currentPath)),
      } : undefined;
      files.push({ path: original.path, currentPath, test, ...(sceneChecks ? { sceneChecks } : {}), added: original.status === 'A', exists,
        retainedLines: introduced.filter(a => kept.has(initial.get(a.line)?.token ?? '')).length,
        lostAssertions, ...(pack ? { scenes } : {}), ...(!test ? { lostLines } : {}), replacements: [...replacements.values()] });
    }
    if (elapsedMs >= readMs || (options.remainingMs?.() ?? Infinity) <= 0) return tooLong();
    return { pr, head, landing, measuredOn, ancestor, reverted, files };
  } catch { return null; }
}
