#!/usr/bin/env bun
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import { isAbsolute, basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { debug } from '../../src/debug/log.js';
import { effectiveInstanceRoot } from '../../src/instance/resolve.js';
import type { ReleaseManifest } from '../../src/release-loop/manifest.js';
import { flipNextReleaseMarkers, foldPreLandedNotes, renderReleaseNotes } from './release-docs.js';
import { emitNodeResult, lastResult, nodeOutput, readGraphContext, type GraphContext } from './node-verdict.js';
import { reusableTui, withTuiOutcome } from './tui-node-checks.js';
import { releaseCutRecord } from './release-cut-record.js';
import { catalogRouteModelId } from '../../src/kit/resource-facts/llm-catalog.js';

interface DocsResult {
  outcome: 'ok' | 'error';
  version: string | null;
  notes?: string;
  flipped?: string[];
  pages?: string;
  error?: string;
  branch?: string;
  worktree?: string;
  translationFallbacks?: number;
  artifactOwner?: { runId: string; attempt: number; localBackup?: string; remoteBackup?: string; remoteHead?: string };
}

type TranslationRunner = (line: string) => string;
type LlmSpawn = (command: string, args: string[], options: SpawnSyncOptionsWithStringEncoding) => SpawnSyncReturns<string>;

const HANGUL = /[\uac00-\ud7a3]/;
// Allow common English typography without accepting arbitrary non-ASCII letters, digits, or symbols.
const PUBLIC_TRANSLATION_NON_ASCII = /[^\x00-\x7f\u00a0\u00a1\u00ab\u00b7\u00bb\u00bf\u2010-\u2015\u2018-\u201f\u2022\u2026]/u;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function splitMarkdownPrefix(raw: string): { prefix: string; text: string } {
  let cursor = /^[\t ]*/.exec(raw)![0].length;
  let sawHeading = false;
  while (cursor < raw.length) {
    const rest = raw.slice(cursor);
    const token = /^>[\t ]*/.exec(rest)
      ?? /^(?:[-+*]|\d+[.)])[\t ]+/.exec(rest)
      ?? (!sawHeading ? /^#{1,6}[\t ]+/.exec(rest) : null);
    if (!token) break;
    if (token[0][0] === '#') sawHeading = true;
    cursor += token[0].length;
  }
  return { prefix: raw.slice(0, cursor), text: raw.slice(cursor) };
}

function markdownFenceLine(raw: string, closing = false): { marker: string; quoteDepth: number; listDepth: number } | undefined {
  let cursor = 0;
  const columns = (start: number): { end: number; width: number } => {
    let end = start;
    let width = 0;
    while (raw[end] === ' ' || raw[end] === '\t') {
      width = raw[end] === '\t' ? width + (4 - (width % 4)) : width + 1;
      end++;
    }
    return { end, width };
  };
  const initialIndent = columns(cursor);
  if (initialIndent.width > 3) return undefined;
  cursor = initialIndent.end;
  let quoteDepth = 0;
  let listDepth = 0;
  while (cursor < raw.length) {
    const before = columns(cursor);
    if (before.width > 3) break;
    const tokenStart = before.end;
    if (raw[tokenStart] === '>') {
      cursor = tokenStart + 1;
      if (raw[cursor] === ' ') cursor++;
      quoteDepth++;
      continue;
    }
    const list = /^(?:[-+*]|\d+[.)])[\t ]+/.exec(raw.slice(tokenStart));
    if (list) {
      cursor = tokenStart + list[0].length;
      listDepth++;
      continue;
    }
    break;
  }
  const contentIndent = columns(cursor);
  if (contentIndent.width > 3) return undefined;
  cursor = contentIndent.end;
  const marker = /^(?:`{3,}|~{3,})/.exec(raw.slice(cursor))?.[0];
  if (!marker) return undefined;
  const tail = raw.slice(cursor + marker.length);
  if (closing && !/^[\t ]*$/.test(tail)) return undefined;
  return { marker, quoteDepth, listDepth };
}

/**
 * The CLI that answers the translation boundary. `ELANOUS_RELEASE_LLM_BIN` lets a fake-bin stand in at
 * this child-process boundary (offline runs, tests) without touching the model or the operator's config.
 */
function llmCliPath(env: NodeJS.ProcessEnv): string {
  return env.ELANOUS_RELEASE_LLM_BIN?.trim() || join(REPO_ROOT, 'bin/elanous.mjs');
}

/** Translate one public note sentence without sending private manifest fields to the model. */
function llmForEnglish(line: string, llmSpawn: LlmSpawn = spawnSync, env: NodeJS.ProcessEnv = process.env): string {
  const prompt = [
    'Translate the following public release-note sentence into concise English.',
    'Return only the translated sentence. Preserve product names, code, Markdown links, and meaning.',
    'Do not add facts, headings, quotes, or commentary.',
    '',
    line,
  ].join('\n');
  const result = llmSpawn(process.execPath, [llmCliPath(env), 'llm', '--json', prompt], {
    // Pin the approved translation model for this child only; do not mutate the operator's config.
    cwd: process.cwd(), env: { ...process.env, ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: catalogRouteModelId('or-glm') },
    encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`llm failed: ${result.error?.message ?? result.stderr ?? result.stdout}`);
  const payload = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? 'null') as { reply?: unknown; error?: unknown };
  if (typeof payload.reply !== 'string') throw new Error(typeof payload.error === 'string' ? payload.error : 'llm returned no reply');
  return payload.reply;
}

function translatePublicText(text: string, runner: TranslationRunner, failures: string[], cache: Map<string, string>): string {
  let fence: { marker: string; quoteDepth: number; listDepth: number } | undefined;
  let inHtmlComment = false;
  const translatePlain = (raw: string): string => {
    const { prefix, text: untrimmed } = splitMarkdownPrefix(raw);
    const source = untrimmed.trim();
    if (!HANGUL.test(source)) return raw;
    let translated = cache.get(source);
    if (translated === undefined) {
      try {
        const candidate = runner(source).trim();
        const alphanumeric = [...candidate].filter((character) => /[\p{L}\p{N}]/u.test(character));
        if (!candidate || HANGUL.test(candidate) || alphanumeric.length === 0 || PUBLIC_TRANSLATION_NON_ASCII.test(candidate)) {
          throw new Error('translation is empty or contains unsupported non-ASCII characters');
        }
        translated = candidate;
        cache.set(source, candidate);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        translated = source;
        cache.set(source, source);
        debug.log('release-loop.docs', 'public-note-translation-fallback', { reason: failures.at(-1) });
        return raw;
      }
    }
    const trailingWhitespace = /\s*$/.exec(untrimmed)?.[0] ?? '';
    return `${prefix}${translated}${trailingWhitespace}`;
  };
  return text.split(/(\r?\n)/).map((raw, index) => {
    if (index % 2 === 1) return raw;
    const failuresBeforeLine = failures.length;
    const finishLine = (value: string): string => failures.length > failuresBeforeLine ? raw : value;
    const fenceLine = inHtmlComment ? undefined : markdownFenceLine(raw);
    if (fence) {
      const closingFence = !inHtmlComment ? markdownFenceLine(raw, true) : undefined;
      if (closingFence && closingFence.quoteDepth === fence.quoteDepth && closingFence.listDepth <= fence.listDepth
        && closingFence.marker[0] === fence.marker[0] && closingFence.marker.length >= fence.marker.length) fence = undefined;
      return raw;
    }
    if (fenceLine) { fence = fenceLine; return raw; }
    let output = '';
    let cursor = 0;
    let plainStart = 0;
    while (cursor < raw.length) {
      if (inHtmlComment) {
        const end = raw.indexOf('-->', cursor);
        if (end < 0) return finishLine(output + raw.slice(cursor));
        output += raw.slice(cursor, end + 3);
        cursor = end + 3;
        plainStart = cursor;
        inHtmlComment = false;
        continue;
      }
      if (raw[cursor] === '`') {
        let delimiterLength = 1;
        while (raw[cursor + delimiterLength] === '`') delimiterLength++;
        let end = raw.indexOf('`'.repeat(delimiterLength), cursor + delimiterLength);
        while (end >= 0) {
          let endLength = 1;
          while (raw[end + endLength] === '`') endLength++;
          if (endLength === delimiterLength) break;
          end = raw.indexOf('`'.repeat(delimiterLength), end + endLength);
        }
        output += translatePlain(raw.slice(plainStart, cursor));
        if (end < 0) return finishLine(output + raw.slice(cursor));
        output += raw.slice(cursor, end + delimiterLength);
        cursor = end + delimiterLength;
        plainStart = cursor;
        continue;
      }
      if (raw.startsWith('<!--', cursor)) {
        output += translatePlain(raw.slice(plainStart, cursor)) + '<!--';
        cursor += 4;
        plainStart = cursor;
        inHtmlComment = true;
        continue;
      }
      cursor++;
    }
    output += translatePlain(raw.slice(plainStart));
    return finishLine(output);
  }).join('');
}

function* markdownFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* markdownFiles(path);
    else if (entry.isFile() && entry.name.endsWith('.md')) yield path;
  }
}

function atomicWrite(path: string, text: string, writeTemp: (path: string, text: string) => void): void {
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    writeTemp(temp, text);
    if (existsSync(path)) chmodSync(temp, statSync(path).mode);
    renameSync(temp, path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function graphInput(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const value = env.ELANOUS_GRAPH_CONTEXT;
  if (!value) return {};
  const context: unknown = JSON.parse(value.trimStart().startsWith('{') ? value : readFileSync(value, 'utf8'));
  if (!context || typeof context !== 'object' || !('input' in context)) return {};
  const input = context.input;
  return input && typeof input === 'object' ? input as Record<string, unknown> : {};
}

/** Apply the cutoff manifest to the public documentation checkout. */
export function runDocs(
  args: string[], base = process.cwd(), env: NodeJS.ProcessEnv = process.env,
  deps: { stateRoot?: string; writeTemp?: (path: string, text: string) => void; translateLine?: TranslationRunner; llmSpawn?: LlmSpawn } = {},
): DocsResult {
  let version: string | null = null;
  try {
    const input = graphInput(env);
    version = typeof input.version === 'string' ? input.version : null;
    let root = typeof input.base === 'string' ? input.base : base;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--json') continue;
      if (arg === '--version' || arg === '--base') {
        const value = args[++i];
        if (!value || value.startsWith('--')) throw new Error(`value required for ${arg}`);
        if (arg === '--version') version = value;
        else root = value;
        continue;
      }
      throw new Error(`unknown argument: ${arg}`);
    }
    if (!version || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:rc|alpha|beta)\.(?:0|[1-9]\d*))?$/.test(version)) {
      throw new Error('version required (--version or ELANOUS_GRAPH_CONTEXT.input.version): x.y.z');
    }
    root = resolve(root);
    const manifestPath = join(deps.stateRoot ?? effectiveInstanceRoot(), 'release', version, 'manifest.json');
    const manifest: ReleaseManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest.version !== version || !Array.isArray(manifest.in)) throw new Error(`invalid release manifest: ${manifestPath}`);
    const notes = join(root, 'release/public/docs/releases', `${version}.md`);
    const pages = join(root, 'website/pages.json');
    const docRoot = join(root, 'release/public/docs');
    const id = `releases/${version}`;
    const registry: { pages?: Array<{ id: string; [key: string]: unknown }> } = JSON.parse(readFileSync(pages, 'utf8'));
    if (!Array.isArray(registry.pages)) throw new Error(`invalid pages registry: ${pages}`);
    const count = registry.pages.filter((page) => page.id === id).length;
    if (count > 1) throw new Error(`duplicate pages entry: ${id}`);
    const translationFailures: string[] = [];
    const translateLine = deps.translateLine ?? ((line) => llmForEnglish(line, deps.llmSpawn, env));
    const translationCache = new Map<string, string>();
    const publicEntries = new Set(['feat', 'fix', 'security']);
    const notesManifest: ReleaseManifest = {
      ...manifest,
      in: manifest.in.map((entry) => entry.line && publicEntries.has(entry.kind ?? '')
        ? { ...entry, line: translatePublicText(entry.line, translateLine, translationFailures, translationCache) }
        : entry),
    };
    const renderedNotes = renderReleaseNotes(notesManifest, version);
    const existingNotes = existsSync(notes) ? readFileSync(notes, 'utf8') : null;
    const translatedExistingNotes = existingNotes === null
      ? null
      : translatePublicText(existingNotes, translateLine, translationFailures, translationCache);
    // A PR may land its own line (or the headline) in this version's notes before the loop runs.
    // Fold it in rather than refusing (which stalled the release) or overwriting (which lost it).
    let notesText: string | null = null;
    if (count === 0 && translatedExistingNotes !== null) {
      if (existingNotes !== renderedNotes) {
        const fold = foldPreLandedNotes(translatedExistingNotes, renderedNotes);
        notesText = fold.text;
        debug.log('release-loop.docs', 'pre-landed-lines-folded', { version, count: fold.folded });
      }
    } else if (count > 0 && existingNotes !== null && translatedExistingNotes !== existingNotes) {
      // A resumed docs node may find its own earlier Korean output already registered.
      notesText = translatedExistingNotes;
    }
    if (count === 0) {
      const first = registry.pages.findIndex((page) => page.id.startsWith('releases/'));
      registry.pages.splice(first < 0 ? registry.pages.length : first, 0, {
        id, slug: `/releases/${version.replaceAll('.', '-')}`,
        source: `release/public/docs/releases/${version}.md`, title: version,
        summary: `Changes in ${version}.`, read_when: [`You want to know what changed in ${version}`],
        position: 0, since: version,
      });
    }
    const changed: Array<[string, string]> = [];
    for (const path of markdownFiles(docRoot)) {
      if (path === notes) continue;
      const before = readFileSync(path, 'utf8');
      const after = flipNextReleaseMarkers(before, version);
      if (after !== before) changed.push([path, after]);
    }
    const writeTemp = deps.writeTemp ?? writeFileSync;
    if (notesText !== null) atomicWrite(notes, notesText, writeTemp);
    else if (!existsSync(notes)) atomicWrite(notes, renderedNotes, writeTemp);
    for (const [path, text] of changed) atomicWrite(path, text, writeTemp);
    if (count === 0) atomicWrite(pages, JSON.stringify(registry, null, 2) + '\n', writeTemp);
    return { outcome: 'ok', version, notes, flipped: changed.map(([path]) => path), pages,
      ...(translationFailures.length ? { translationFallbacks: translationFailures.length } : {}) };
  } catch (error) {
    return { outcome: 'error', version, error: error instanceof Error ? error.message : String(error) };
  }
}

// Prefetch artifacts live alongside THIS graph run's numbered context files, never in a global version cache.
const SHA = /^[0-9a-f]{40}$/i;
const PREFETCH_DEADLINE_MS = 15 * 60_000;
type Cut = { version: string; commit: string; manifestHash: string };
// Two separately published cache files: a finished TUI must survive a docs failure or delay,
// so it never lives inside the same file as the docs result (should-fix ②).
type TuiCache = Cut & { tui: Record<string, unknown> };
type DocsCache = Cut & { main: string; tree: string; docs: DocsResult };
type PrefetchCache = DocsCache & { tui: Record<string, unknown> | null };
type Runner = (command: string, args: string[], cwd?: string, timeout?: number, env?: NodeJS.ProcessEnv) => string;
export const commandRunner: Runner = (command, args, cwd, timeout, env) => {
  const output = spawnSync(command, args, { cwd, env: env ?? process.env, timeout: timeout ?? 15 * 60_000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (output.status !== 0 || output.error) throw new Error(`${command} ${args[0]} failed: ${output.error ?? output.stderr ?? output.stdout}`);
  return output.stdout.trim();
};

function runCacheDir(env: NodeJS.ProcessEnv): string {
  const path = env.ELANOUS_GRAPH_CONTEXT;
  if (!path || !isAbsolute(path) || !/^\d+\.json$/.test(basename(path)) || !dirname(path).endsWith('.json.contexts')) {
    throw new Error('prefetch requires an absolute graph run context file');
  }
  return join(dirname(path), 'docs-prefetch');
}
function cutFor(context: GraphContext, stateRoot: string): Cut {
  const version = context.input.version;
  const commit = nodeOutput(context, 'version-release', 'commit');
  if (context.outputs['version-release']?.outcome !== 'ok' || !SHA.test(commit)) throw new Error('invalid release commit');
  const raw = readFileSync(join(stateRoot, 'release', version, 'manifest.json'));
  const manifest = JSON.parse(raw.toString()) as ReleaseManifest;
  if (manifest.version !== version || manifest.cutoff?.sha !== commit || !Array.isArray(manifest.in)) throw new Error('manifest cutoff differs from release commit');
  return { version, commit, manifestHash: createHash('sha256').update(raw).digest('hex') };
}
/** Exclusive create — true iff this caller is the first to claim the run's prefetch slot. */
function claimPrefetch(dir: string, owner: 'worker' | 'docs'): boolean {
  try { writeFileSync(join(dir, 'claim'), owner, { flag: 'wx' }); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
}
function cacheFile(dir: string, cut: Cut): string {
  return join(dir, `${cut.commit}-${cut.manifestHash}.json`);
}
function tuiCacheFile(dir: string, cut: Cut): string {
  return join(dir, `${cut.commit}-${cut.manifestHash}.tui.json`);
}
function loadTuiCache(dir: string, cut: Cut): TuiCache | null {
  try {
    const value = JSON.parse(readFileSync(tuiCacheFile(dir, cut), 'utf8')) as TuiCache;
    if (value.version !== cut.version || value.commit !== cut.commit || value.manifestHash !== cut.manifestHash) return null;
    return value;
  } catch { return null; }
}
/** Publish `data` to `path` atomically (temp + rename), so a reader never sees a partial file. */
function publish(path: string, data: unknown): void {
  const staged = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(staged, JSON.stringify(data) + '\n');
  try { renameSync(staged, path); } catch (error) { rmSync(staged, { force: true }); throw error; }
}
function loadCache(dir: string, cut: Cut): DocsCache | null {
  try {
    const value = JSON.parse(readFileSync(cacheFile(dir, cut), 'utf8')) as DocsCache;
    if (value.version !== cut.version || value.commit !== cut.commit || value.manifestHash !== cut.manifestHash
      || !SHA.test(value.main) || dirname(value.tree) !== dir || !/^tree-[0-9a-f-]{36}$/.test(basename(value.tree)) || !existsSync(value.tree)
      || value.docs?.outcome !== 'ok' || value.docs.version !== cut.version
      || value.docs.notes !== join(value.tree, 'release/public/docs/releases', `${cut.version}.md`)
      || value.docs.pages !== join(value.tree, 'website/pages.json')
      || !existsSync(value.docs.notes) || !existsSync(value.docs.pages)) return null;
    return value;
  } catch { return null; }
}

/** Worker performs ONLY local reads and temporary worktree writes; failure is a cache miss, not a gate failure. */
export function stagePrefetch(context: GraphContext, env: NodeJS.ProcessEnv = process.env, repo = process.cwd(),
  runner: Runner = commandRunner, deps: { stateRoot?: string; tui?: (commit: string) => Record<string, unknown> | null; deadline?: number } = {}): PrefetchCache {
  // One whole-worker deadline: every step gets at most the time left, and no step starts after it.
  const deadline = deps.deadline ?? Date.now() + PREFETCH_DEADLINE_MS;
  const left = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error('prefetch worker deadline exceeded');
    return ms;
  };
  const run: Runner = (command, args, cwd, timeout, childEnv) => runner(command, args, cwd, Math.min(timeout ?? 15 * 60_000, left()), childEnv);
  const dir = runCacheDir(env);
  const stateRoot = deps.stateRoot ?? effectiveInstanceRoot();
  const cut = cutFor(context, stateRoot);
  mkdirSync(dir, { recursive: true });
  const already = loadCache(dir, cut);
  if (already) return { ...already, tui: loadTuiCache(dir, cut)?.tui ?? null };
  // An attempt gets its own path. A failed add can only remove a tree belonging to this attempt,
  // even when an earlier cut or a concurrent worker has a checkout in the same run directory.
  const tree = join(dir, `tree-${randomUUID()}`);
  let added = false;
  // `git worktree add` can fail AFTER creating the tree directory (e.g. a failed checkout): clean up
  // whenever the add succeeded OR the tree is on disk, so a retry of this run is never blocked (should-fix ①).
  const removeTree = () => {
    if (!(added || existsSync(tree))) return;
    try { runner('git', ['worktree', 'remove', '--force', tree], repo, 60_000); } catch { /* preserve original failure */ }
    // A remove that failed (or could not unregister the tree) must still leave no blocking directory behind.
    if (existsSync(tree)) rmSync(tree, { recursive: true, force: true });
  };
  try {
    const main = run('git', ['rev-parse', '--verify', 'origin/main^{commit}'], repo);
    if (!SHA.test(main)) throw new Error('invalid origin/main commit');
    const cachedTui = loadTuiCache(dir, cut);
    // TUI runs against the cut, on its own isolated session, before touching the docs checkout.
    // tui-sim-node.ts prints the RAW result (no `outcome`); judge it the way node-verdict.ts tui would before reuse.
    // Publish the reusable TUI in its OWN file the moment it is confirmed — a later docs failure or
    // delay must not throw away a finished TUI (should-fix ②).
    const tui = cachedTui ? cachedTui.tui : reusableTui(withTuiOutcome(0, deps.tui ? deps.tui(cut.commit) : (() => {
      const tuiRun = spawnSync('bun', ['scripts/release-loop/tui-sim-node.ts', '--commit', cut.commit, '--json'], {
        cwd: repo, timeout: Math.min(6 * 60_000, left()), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
      return tuiRun.status === 0 ? lastResult({ status: tuiRun.status, stdout: tuiRun.stdout ?? '', stderr: tuiRun.stderr ?? '' }) ?? null : null;
    })()), cut.commit);
    if (tui && !cachedTui) publish(tuiCacheFile(dir, cut), { ...cut, tui });
    run('git', ['worktree', 'add', '--detach', tree, main], repo);
    added = true;
    run('bun', ['install', '--frozen-lockfile'], tree);
    // Docs staging runs as its own process so the whole-worker deadline can stop it (an in-process call could not be).
    const docsOut = run(process.execPath, [resolve(import.meta.filename), '--version', cut.version, '--base', tree, '--json'], repo, undefined,
      { ...process.env, ELANOUS_GRAPH_CONTEXT: '', ELANOUS_STATE_DIR: stateRoot });
    const docs = JSON.parse(docsOut.trim().split('\n').at(-1) ?? 'null') as DocsResult;
    if (!docs || typeof docs !== 'object') throw new Error('docs staging returned no result');
    if (docs.outcome !== 'ok') throw new Error(docs.error ?? 'docs staging failed');
    // Recheck the cut before publishing an atomic result; stale results are never reused.
    left();
    const finalCut = cutFor(context, stateRoot);
    if (finalCut.manifestHash !== cut.manifestHash) throw new Error('manifest changed during prefetch');
    const result: PrefetchCache = { ...cut, main, tree, docs, tui };
    const docsCache: DocsCache = { ...cut, main, tree, docs };
    // Publication handshake: whoever creates `claim` first (O_EXCL) wins. The docs node claims before it reads,
    // so a worker that loses can never publish a cache that a docs attempt would consume.
    if (!claimPrefetch(dir, 'worker')) throw new Error('docs node already ran; late prefetch is discarded');
    publish(cacheFile(dir, cut), docsCache);
    return result;
  } catch (error) {
    removeTree();
    throw error;
  }
}

/** TUI is measured against the cut commit, so reuse keys on commit ⊕ manifest hash only — origin/main is a docs-tree input, not a TUI input. */
export function joinTui(context: GraphContext, env: NodeJS.ProcessEnv, repo: string,
  fallback: (commit: string) => { status: number | null; stdout: string; stderr: string } = (commit) => {
    const output = spawnSync('bun', ['scripts/release-loop/node-verdict.ts', 'tui'], {
      cwd: repo, env, encoding: 'utf8', timeout: 7 * 60_000, maxBuffer: 16 * 1024 * 1024,
    });
    return { status: output.status, stdout: output.stdout ?? '', stderr: output.stderr ?? '' };
  }, stateRoot = effectiveInstanceRoot()): Record<string, unknown> {
  if (context.outputs.upgrade?.outcome !== 'ok') throw new Error('upgrade did not pass');
  // Any failure to key the cache (no manifest, cutoff mismatch, no run dir) is a cache miss → original TUI path.
  // The TUI cache file is independent of docs (should-fix ②): a docs failure or delay never blocks this read.
  let cut: Cut | null = null;
  let cached: TuiCache | null = null;
  try { cut = cutFor(context, stateRoot); cached = loadTuiCache(runCacheDir(env), cut); } catch { /* cache miss */ }
  const reused = cut && cached?.tui && reusableTui(cached.tui, cut.commit);
  if (reused) return { ...reused, outcome: 'ok', summary: `tui ${reused.verdict}` };
  // Preserve node-verdict.ts's exit convention and last-JSON output on a cache miss.
  const output = fallback(cut?.commit ?? String(releaseCutRecord(context)?.commit ?? ''));
  const data = lastResult(output);
  if (!data) throw new Error(`tui fallback returned no verdict: ${output.stderr}`);
  // A timed-out or crashed fallback never passes on an earlier success line: exit status, outcome and verdict must agree.
  // node-verdict.ts convention: ok ↔ exit 0 with pass|flaky · fail ↔ exit 1 with fail · error ↔ exit 2.
  const agrees = output.status === 0 ? data.outcome === 'ok' && (data.verdict === 'pass' || data.verdict === 'flaky')
    : output.status === 1 ? data.outcome === 'fail' && data.verdict === 'fail'
      : output.status === 2 ? data.outcome === 'error' && data.verdict === 'fail' : false;
  if (!agrees) {
    throw new Error(`tui fallback exited ${output.status} with outcome ${String(data.outcome)} / verdict ${String(data.verdict)}`);
  }
  return data;
}

export function graphDocs(context: GraphContext, env: NodeJS.ProcessEnv, repo: string, run: Runner = commandRunner,
  stateRoot = effectiveInstanceRoot()): DocsResult {
  const version = context.input.version;
  if (context.runId) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(context.runId))
      return { outcome: 'error', version, error: 'invalid release runId' };
    return graphDocsOwned(context, env, repo, run, stateRoot);
  }
  let tree: string | undefined;
  // Before ANY check (and so also on every failure path): only the first docs attempt may consume a staged cache,
  // and only when the worker won the claim; otherwise this attempt claims the slot so a late worker cannot publish.
  let mayConsume = false;
  let cacheDir: string | undefined;
  try {
    cacheDir = runCacheDir(env);
    mkdirSync(cacheDir, { recursive: true });
    const closed = join(cacheDir, 'docs-closed');
    const firstAttempt = !existsSync(closed);
    writeFileSync(closed, `${new Date().toISOString()}\n`);
    const docsWon = claimPrefetch(cacheDir, 'docs');
    mayConsume = firstAttempt && !docsWon && readFileSync(join(cacheDir, 'claim'), 'utf8') === 'worker';
  } catch { /* standalone/legacy graph — no prefetch */ }
  try {
    // No fetch (nor any write to remote) until every gate is verified.
    for (const node of ['gate', 'prepare', 'upgrade', 'tui']) if (context.outputs[node]?.outcome !== 'ok') throw new Error(`${node} did not pass`);
    let cached: DocsCache | null = null;
    // A cache key that cannot be computed is a miss — the original fresh-worktree path runs.
    if (mayConsume && cacheDir) { try { const cut = cutFor(context, stateRoot); cached = loadCache(cacheDir, cut); } catch { cached = null; } }
    const branch = `release-docs/${version}`;
    run('git', ['fetch', 'origin', 'main'], repo);
    const main = run('git', ['rev-parse', '--verify', 'origin/main^{commit}'], repo);
    if (cached && cached.main === main && SHA.test(main)) {
      tree = cached.tree;
      // Attach the staged detached checkout to the branch only at the late docs node.
      run('git', ['-C', tree, 'switch', '-c', branch], repo);
      // Consumed: a resumed run must not reuse a tree that is now on the branch (fresh path instead).
      rmSync(cacheFile(cacheDir!, cached), { force: true });
    } else {
      const root = mkdtempSync(join(tmpdir(), 'release-docs-'));
      tree = join(root, 'tree');
      run('git', ['worktree', 'add', '-b', branch, tree, 'origin/main'], repo);
      run('bun', ['install', '--frozen-lockfile'], tree);
    }
    const result = cached && cached.main === main ? cached.docs : runDocs(['--version', version, '--base', tree, '--json'], repo, env, { stateRoot });
    if (result.outcome !== 'ok') throw new Error(result.error ?? 'docs generation failed');
    run('git', ['add', 'release/public/docs', 'website/pages.json'], tree);
    run('git', ['commit', '-m', `docs: release ${version}`], tree);
    run('git', ['push', '-u', 'origin', branch], tree);
    return { ...result, branch, worktree: tree };
  } catch (error) {
    return { outcome: 'error', version, error: error instanceof Error ? error.message : String(error), ...(tree ? { worktree: tree } : {}) };
  }
}

type DocsOwner = NonNullable<DocsResult['artifactOwner']>;
type DocsReceipt = { owner: DocsOwner; branch: string; worktree: string; outcome: 'staged' | 'pushed'; result?: DocsResult; head?: string };

/** The resume count is part of the artifact key; the first run has attempt zero. */
function docsAttempt(stateRoot: string, version: string, runId: string): number {
  const path = join(stateRoot, 'release', version, 'resume-attempts', `${runId}.json`);
  if (!existsSync(path)) return 0;
  const value = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown; runId?: unknown; attempts?: unknown };
  if (value.version !== version || value.runId !== runId || !Array.isArray(value.attempts)
    || value.attempts.some((at) => typeof at !== 'string' || !Number.isFinite(Date.parse(at))))
    throw new Error(`invalid release resume attempts ledger: ${path}`);
  return value.attempts.length;
}

function docsReceipt(path: string): DocsReceipt | null {
  if (!existsSync(path)) return null;
  const value = JSON.parse(readFileSync(path, 'utf8')) as DocsReceipt;
  if (!value || typeof value !== 'object' || !value.owner || typeof value.owner.runId !== 'string'
    || !Number.isSafeInteger(value.owner.attempt) || typeof value.worktree !== 'string'
    || typeof value.branch !== 'string' || !['staged', 'pushed'].includes(value.outcome))
    throw new Error(`invalid docs ownership receipt: ${path}`);
  return value;
}

function remoteBranchHead(run: Runner, repo: string, branch: string): string | null {
  const line = run('git', ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], repo).trim();
  if (!line) return null;
  const match = /^([0-9a-f]{40})\s+refs\/heads\/[^\s]+$/i.exec(line);
  if (!match) throw new Error(`invalid remote docs branch response: ${line}`);
  return match[1]!;
}

function graphDocsOwned(context: GraphContext, env: NodeJS.ProcessEnv, repo: string, run: Runner, stateRoot: string): DocsResult {
  const version = context.input.version;
  const runId = context.runId!;
  let tree: string | undefined;
  let owner: DocsOwner | undefined;
  let mayConsume = false;
  let cacheDir: string | undefined;
  try {
    cacheDir = runCacheDir(env);
    mkdirSync(cacheDir, { recursive: true });
    const closed = join(cacheDir, 'docs-closed');
    const firstAttempt = !existsSync(closed);
    writeFileSync(closed, `${new Date().toISOString()}\n`);
    const docsWon = claimPrefetch(cacheDir, 'docs');
    mayConsume = firstAttempt && !docsWon && readFileSync(join(cacheDir, 'claim'), 'utf8') === 'worker';
  } catch { /* standalone graph: no prefetch slot */ }
  try {
    for (const node of ['gate', 'prepare', 'upgrade', 'tui']) if (context.outputs[node]?.outcome !== 'ok') throw new Error(`${node} did not pass`);
    const attempt = docsAttempt(stateRoot, version, runId);
    const branch = `release-docs/${version}`;
    const receiptPath = join(stateRoot, 'release', version, 'docs-branch-owner.json');
    const previous = docsReceipt(receiptPath);
    const sameOwner = previous?.owner.runId === runId && previous.owner.attempt === attempt && previous.branch === branch;
    let cached: DocsCache | null = null;
    if (mayConsume && cacheDir) { try { cached = loadCache(cacheDir, cutFor(context, stateRoot)); } catch { cached = null; } }
    run('git', ['fetch', 'origin', 'main'], repo);
    const main = run('git', ['rev-parse', '--verify', 'origin/main^{commit}'], repo);
    if (!SHA.test(main)) throw new Error('invalid origin/main commit');
    let local = '';
    try { local = run('git', ['show-ref', '--verify', '--hash', `refs/heads/${branch}`], repo).trim(); }
    catch { /* No local branch is the normal first-run case. */ }
    const remote = remoteBranchHead(run, repo, branch);
    owner = { runId, attempt };
    if (sameOwner && local && existsSync(previous!.worktree)) {
      tree = previous!.worktree;
      if (run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], tree) !== branch) throw new Error('docs owner worktree changed branch');
      if (previous!.outcome === 'pushed' && previous!.head === local && remote === local && previous!.result?.outcome === 'ok')
        return { ...previous!.result, artifactOwner: previous!.owner };
      if (remote && run('git', ['merge-base', remote, local], repo) !== remote)
        throw new Error(`same-run docs remote diverged: ${branch}`);
    } else {
      const suffix = `${runId}-${attempt}-${randomUUID()}`;
      if (local) {
        const localBackup = `release-docs-backup/${version}/${suffix}`;
        run('git', ['branch', '-m', branch, localBackup], repo);
        owner.localBackup = localBackup;
      }
      if (remote) {
        const remoteBackup = `release-docs-backup/${version}/${suffix}`;
        run('git', ['fetch', 'origin', `refs/heads/${branch}`], repo);
        if (run('git', ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], repo) !== remote)
          throw new Error(`remote docs branch changed while backing up: ${branch}`);
        const changed = run('git', ['diff', '--name-only', `${main}...${remote}`], repo).split('\n').filter(Boolean);
        if (changed.some((path) => !path.startsWith('release/public/docs/') && path !== 'website/pages.json'))
          throw new Error(`foreign docs branch changes outside public docs: ${changed.join(', ')}`);
        run('git', ['push', 'origin', `${remote}:refs/heads/${remoteBackup}`], repo);
        if (remoteBranchHead(run, repo, remoteBackup) !== remote) throw new Error('remote docs backup not verified');
        owner.remoteBackup = remoteBackup;
        owner.remoteHead = remote;
      }
      const useCache = !remote && cached?.main === main && SHA.test(main);
      if (useCache) {
        tree = cached!.tree;
        run('git', ['-C', tree, 'switch', '-c', branch], repo);
        rmSync(cacheFile(cacheDir!, cached!), { force: true });
      } else {
        const root = mkdtempSync(join(tmpdir(), 'release-docs-'));
        tree = join(root, 'tree');
        run('git', ['worktree', 'add', '-b', branch, tree, main], repo);
      }
      // A foreign ref is incorporated by a normal merge, keeping the original branch fast-forwardable.
      // Restore the docs inputs from main before generating this run's notes: old output is history, not input.
      if (remote) {
        run('git', ['merge', '--no-ff', '--no-edit', remote], tree);
        run('git', ['restore', '--source', main, '--staged', '--worktree', '--', 'release/public/docs', 'website/pages.json'], tree);
      }
      const receipt: DocsReceipt = { owner, branch, worktree: tree, outcome: 'staged' };
      mkdirSync(dirname(receiptPath), { recursive: true });
      publish(receiptPath, receipt);
      if (!useCache) run('bun', ['install', '--frozen-lockfile'], tree);
    }
    const result = cached?.tree === tree && cached.main === main ? cached.docs
      : runDocs(['--version', version, '--base', tree, '--json'], repo, env, { stateRoot });
    if (result.outcome !== 'ok') throw new Error(result.error ?? 'docs generation failed');
    run('git', ['add', 'release/public/docs', 'website/pages.json'], tree);
    const changes = run('git', ['diff', '--cached', '--name-only'], tree).trim();
    if (changes) run('git', ['commit', '-m', `docs: release ${version}`], tree);
    // No force: a concurrent remote update fails and leaves both branch and backup intact.
    run('git', ['push', '-u', 'origin', branch], tree);
    const head = run('git', ['rev-parse', '--verify', 'HEAD'], tree);
    const output: DocsResult = { ...result, branch, worktree: tree, artifactOwner: owner };
    publish(receiptPath, { owner, branch, worktree: tree, outcome: 'pushed', head, result: output } satisfies DocsReceipt);
    return output;
  } catch (error) {
    return { outcome: 'error', version, error: error instanceof Error ? error.message : String(error),
      ...(tree ? { worktree: tree } : {}), ...(owner ? { artifactOwner: owner } : {}) };
  }
}

/** Detached prefetch worker; an asynchronous spawn failure is logged as a cache miss and never escapes the node. */
export function startPrefetchWorker(version: string, commit: string,
  spawnWorker: () => ReturnType<typeof spawn> = () => spawn(process.execPath, [resolve(import.meta.filename), '--prefetch-worker'], {
    cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', 'ignore', 'ignore'],
  })): number {
  const child = spawnWorker();
  child.on('error', (error) => debug.log('release-loop.docs', 'prefetch-skipped', { version, commit, reason: `worker spawn error: ${error.message}` }));
  if (!child.pid) throw new Error('prefetch worker did not start');
  child.unref();
  return child.pid;
}

function graphNodeId(env: NodeJS.ProcessEnv): string | null {
  const location = env.ELANOUS_GRAPH_CONTEXT;
  if (!location) return null;
  const context = JSON.parse(location.trimStart().startsWith('{') ? location : readFileSync(location, 'utf8')) as { nodeId?: unknown; input?: { previousVersion?: unknown }; outputs?: unknown };
  return typeof context.nodeId === 'string' ? context.nodeId : context.input?.previousVersion !== undefined || context.outputs !== undefined ? 'docs' : null;
}

if (import.meta.main) {
  let result: DocsResult | (Record<string, unknown> & { outcome: 'ok' | 'error' | 'fail'; version?: string | null; error?: string });
  let node: string | null = null;
  try {
    node = graphNodeId(process.env);
    if (process.argv.includes('--prefetch-worker')) {
      if (node !== 'prefetch') throw new Error('prefetch worker requires prefetch node');
      const context = readGraphContext();
      stagePrefetch(context);
      // Worker stdout is not a graph verdict; the initiating node has already returned.
      process.exit(0);
    }
    if (node === 'prefetch') {
      let version: string | null = null;
      try {
        const context = readGraphContext();
        version = context.input.version;
        const cut = cutFor(context, effectiveInstanceRoot());
        const dir = runCacheDir(process.env);
        mkdirSync(dir, { recursive: true });
        if (!loadCache(dir, cut)) {
          const pid = startPrefetchWorker(cut.version, cut.commit);
          // This is not a gate: the late nodes validate the atomic artifact or run their original path.
          debug.log('release-loop.docs', 'prefetch-start', { version: cut.version, commit: cut.commit, pid });
        }
        result = { outcome: 'ok', version: cut.version, summary: `prefetch v${cut.version} started` };
      } catch (error) {
        // Any pre-worker failure is a cache miss — the gate and the late nodes' original paths still run.
        const reason = error instanceof Error ? error.message : String(error);
        debug.log('release-loop.docs', 'prefetch-skipped', { version, reason });
        result = { outcome: 'ok', version, summary: `prefetch skipped (cache miss): ${reason}` };
      }
    } else if (node === 'tui') {
      const context = readGraphContext();
      result = { ...joinTui(context, process.env, process.cwd()), version: context.input.version } as typeof result;
    } else if (node === 'docs') {
      result = graphDocs(readGraphContext(), process.env, process.cwd(), commandRunner);
    } else if (node === 'notes-repair') {
      const { runNotesRepair } = await import('./notes-repair.js');
      result = await runNotesRepair(readGraphContext()) as typeof result;
    } else if (node === null) result = runDocs(process.argv.slice(2));
    else throw new Error(`unknown release docs node: ${node}`);
  } catch (error) {
    result = { outcome: 'error', version: null, error: error instanceof Error ? error.message : String(error) };
  }
  debug.log('release-loop.docs', 'result', { node, version: result.version, outcome: result.outcome });
  const details = result as Record<string, unknown>;
  const verdict = details.verdict;
  emitNodeResult({ ...details, outcome: result.outcome, verdict: verdict === 'pass' || verdict === 'flaky' || verdict === 'fail' ? verdict : result.outcome === 'ok' ? 'pass' : 'fail',
    summary: typeof details.summary === 'string' ? details.summary : result.outcome === 'ok'
      ? `docs v${result.version} · ${(details.flipped as string[] | undefined)?.length ?? 0} pages` : `docs: ${result.error ?? 'failed'}` });
  if (result.outcome !== 'ok') process.exitCode = result.outcome === 'fail' ? 1 : node === 'tui' ? 2 : 1;
}
