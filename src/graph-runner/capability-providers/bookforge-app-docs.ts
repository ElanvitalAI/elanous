import { spawn } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry,
} from '../capabilities.js';
import { hashContent } from '../../hasher.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { actionKey, withActionReceipt } from './action-receipt.js';
import type { InProcessHandlerContext, InProcessHandlerResult } from '../in-process-registry.js';
import { homedir } from 'node:os';
import { BOOK_NOT_CHECKED, BOOK_PICTURES_MISSING, bookforgeStart, type BookforgePieces } from './bookforge-pieces.js';
import { bookforgeOnWindows, type BookforgeWindowsHost } from '../../platform/windows-bookforge.js';

const CONTRACT = 'bookforge.app-docs-pdf@1' as const;
/** Re-exec the renderer with the first Python 3.10+ found on PATH. */
const PYTHON_310 = [
  'import getpass, os, shutil, subprocess, sys',
  'from pathlib import Path',
  'need = sys.argv[1:]',
  'cands = []',
  'homes = [Path(os.environ["HOME"])] if os.environ.get("HOME") else []',
  'account = Path("~" + getpass.getuser()).expanduser()',
  'homes += [account] if account not in homes else []',
  'names = ("python3.15", "python3.14", "python3.13", "python3.12", "python3.11", "python3.10", "python3")',
  'fixed = [home / ".local/share/elanous/bin/python3" for home in homes]',
  'fixed += [Path(f"/opt/homebrew/bin/{name}") for name in names]',
  'fixed += [Path(f"/usr/local/bin/{name}") for name in names]',
  'for path in [shutil.which(name) for name in names] + [str(path) for path in fixed if path.is_file()]:',
  '    if path and path not in cands: cands.append(path)',
  'for path in cands:',
  '    probe = subprocess.run([path, "-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"],',
  '                           capture_output=True)',
  '    if probe.returncode == 0:',
  '        os.execv(path, [path, *need])',
  'print("Python 3.10 or newer is required for Bookforge.", file=sys.stderr)',
  'raise SystemExit(1)',
].join('\n');

export function createBookforgeAppDocsRegistry(pluginRoot: string): GraphCapabilityRegistry {
  if (!isAbsolute(pluginRoot)) throw new Error('bookforge plugin root must be absolute');
  const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: CONTRACT,
    input: { type: 'object' },
    output: { type: 'object' },
  });
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'bookforge-app-docs', provides: [CONTRACT], tier: 'free',
    invoke: context => runBookforgeAppDocs(pluginRoot, context),
  });
}

type RenderRun = { status: number | null; stdout: string; stderr: string; error?: Error; aborted: boolean };

/** Kill the isolated renderer process group so its Typst descendants cannot outlive graph cancellation. */
export async function runBoundedBookforgeProcess(command: string, args: string[], signal?: AbortSignal,
  timeoutMs = 10 * 60_000, env?: NodeJS.ProcessEnv): Promise<RenderRun> {
  if (signal?.aborted) return { status: null, stdout: '', stderr: '', aborted: true,
    error: new Error('Bookforge render canceled before start') };
  const deadline = AbortSignal.timeout(timeoutMs);
  const bound = signal ? AbortSignal.any([signal, deadline]) : deadline;
  if (bound.aborted) return { status: null, stdout: '', stderr: '', aborted: true,
    error: new Error('Bookforge render deadline expired before start') };
  return await new Promise(resolveRun => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}),
      detached: process.platform !== 'win32', windowsHide: true });
    let stdout = ''; let stderr = ''; let size = 0; let failure: Error | undefined;
    const killGroup = () => {
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        // Windows has no process group to signal: taskkill ends the renderer with the Typst it started.
        else if (child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill('SIGKILL'));
        else child.kill('SIGKILL');
      } catch { child.kill('SIGKILL'); }
    };
    const stop = (error: Error) => { failure ??= error; killGroup(); };
    const onAbort = () => stop(new Error(deadline.aborted ? 'Bookforge render deadline expired' : 'Bookforge render canceled'));
    bound.addEventListener('abort', onAbort, { once: true });
    if (bound.aborted) onAbort();
    const capture = (part: Buffer, stream: 'stdout' | 'stderr') => {
      size += part.byteLength;
      if (size > 128 * 1024) { stop(new Error('Bookforge renderer output exceeded 128 KiB')); return; }
      if (stream === 'stdout') stdout += part.toString('utf8');
      else stderr += part.toString('utf8');
    };
    child.stdout.on('data', (part: Buffer) => capture(part, 'stdout'));
    child.stderr.on('data', (part: Buffer) => capture(part, 'stderr'));
    child.on('error', error => { failure ??= error; });
    child.on('close', code => {
      bound.removeEventListener('abort', onAbort);
      resolveRun({ status: failure || bound.aborted ? null : code, stdout, stderr,
        aborted: bound.aborted, ...(failure ? { error: failure } : {}) });
    });
  });
}

/** The one line the person reads while the first book on a Windows PC fetches its pieces goes out as the node's progress. */
function windowsHost(context: InProcessHandlerContext): BookforgeWindowsHost {
  return { home: homedir(), ...(context.signal ? { signal: context.signal } : {}),
    say: line => { try { void context.reportProgress?.({ phase: 'materialize', note: line }).catch(() => {}); } catch { /* a line must not stop the book */ } } };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** App-build writes ARCHITECTURE.md during the files stage; a standalone graph passes the path directly. */
function bookforgeRequest(context: InProcessHandlerContext): Record<string, unknown> | undefined {
  const direct = record(context.graphInput);
  if (typeof direct?.designPath === 'string') return direct;
  const outputs = record(context.outputs);
  const files = record(outputs?.files)?.result;
  const written = record(files)?.files;
  const architecture = Array.isArray(written)
    ? written.map(record).find(file => file?.path === 'ARCHITECTURE.md' && typeof file.absolutePath === 'string')
    : undefined;
  const scratch = record(record(outputs?.['source-reserve'])?.result)?.scratchDir;
  if (!architecture || typeof scratch !== 'string') return direct;
  return { designPath: architecture.absolutePath, outDir: scratch, title: '앱 설계' };
}

async function runBookforgeAppDocs(pluginRoot: string, context: InProcessHandlerContext): Promise<InProcessHandlerResult> {
  const input = bookforgeRequest(context);
  if (context.requires !== CONTRACT || !input)
    return { ok: false, outcome: 'failed', error: 'Bookforge graph input missing' };
  const { designPath, outDir, title } = input;
  if (typeof designPath !== 'string' || !isAbsolute(designPath)
    || typeof outDir !== 'string' || !isAbsolute(outDir)
    || typeof title !== 'string' || !title.trim())
    return { ok: false, outcome: 'failed', error: 'Bookforge requires absolute designPath, outDir and title' };
  const renderScript = resolve(import.meta.dir, '../../../skills/bookforge/render_app_docs.py');
  // `python3` on the gate host is 3.9 and cannot import the installed renderer
  // packages. Pick the first 3.10+ interpreter already on PATH.
  const start = await bookforgeStart(['-c', PYTHON_310], {}, python => bookforgeOnWindows(python, windowsHost(context)));
  if ('why' in start) return { ok: false, outcome: 'failed', error: start.why };
  const run = await runBoundedBookforgeProcess(start.command, [...start.lead, renderScript,
    '--design', designPath, '--out', outDir, '--title', title], context.signal, undefined, start.env);
  if (run.error || run.aborted) return { ok: false, outcome: 'failed',
    error: run.error?.message ?? 'Bookforge render canceled', evidence: { exit: run.status, aborted: run.aborted } };
  let result: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(run.stdout.trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid result');
    result = parsed as Record<string, unknown>;
  } catch { return { ok: false, outcome: 'failed', error: 'Bookforge renderer returned no result',
    evidence: { exit: run.status } }; }
  // Windows: the PDF is made, the quality gate did not run there. The design PDF is delivered and says so.
  if (result.unchecked === true && typeof result.pdfPath === 'string')
    return { ok: true, outcome: 'done', result: { pdfPath: result.pdfPath, pageCount: result.pageCount,
      sourceSha256: result.sourceSha256, visualReviewRequired: true, qualityChecked: false, note: BOOK_NOT_CHECKED() },
      evidence: { projectPath: result.projectPath, sourceSha256: result.sourceSha256, exit: run.status } };
  if (run.status !== 0 || result.ok !== true || typeof result.pdfPath !== 'string')
    return { ok: false, outcome: 'failed', error: String(result.error ?? 'Bookforge render failed'),
      evidence: { ...result, exit: run.status } };
  return { ok: true, outcome: 'done', result: { pdfPath: result.pdfPath, pageCount: result.pageCount,
    sourceSha256: result.sourceSha256, visualReviewRequired: true },
    evidence: { projectPath: result.projectPath, sourceSha256: result.sourceSha256, exit: run.status } };
}

const PDF_CONTRACT = 'bookforge.pdf@1';
const manuscriptRenderer = resolve(import.meta.dir, '../../../skills/bookforge/render_manuscript.py');

export type BookforgePdfResult = {
  ok: boolean;
  pdf: string | null;
  pages: number;
  qc_pass: boolean;
  gate_report: string | null;
  book_dir: string | null;
  why?: string;
  /** made, not checked: the PDF exists and the quality gate did not run on this computer (Windows). Neither ok nor an error. */
  unchecked?: true;
  /** pictures the manuscript names that were not found beside it; the book is made without them */
  missing_pictures?: string[];
  /** the sentence about those pictures, for the person */
  note?: string;
};

export function bookforgePdfFailure(why: string, bookDir: string | null): BookforgePdfResult {
  return { ok: false, pdf: null, pages: 0, qc_pass: false, gate_report: null, book_dir: bookDir, why };
}

export function bookforgePdfResult(value: unknown): BookforgePdfResult | undefined {
  const row = record(value);
  if (!row) return;
  const { ok, pdf, pages, qc_pass, gate_report, book_dir, why, unchecked, missing_pictures } = row;
  const missing = Array.isArray(missing_pictures) ? missing_pictures.filter((name): name is string => typeof name === 'string' && !!name).slice(0, 50).map(name => name.slice(0, 120)) : []; // not-policy: a sentence stays readable
  const pathOrNull = (path: unknown): path is string | null => path === null || typeof path === 'string' && isAbsolute(path);
  if (typeof ok !== 'boolean' || typeof qc_pass !== 'boolean'
    || typeof pages !== 'number' || !Number.isSafeInteger(pages) || pages < 0
    || !pathOrNull(pdf) || !pathOrNull(gate_report) || !pathOrNull(book_dir)
    || (unchecked !== undefined && unchecked !== true)
    || (ok ? (unchecked || !pdf || pages === 0 || !qc_pass || !book_dir || !gate_report)
      : unchecked ? (!pdf || pages === 0 || qc_pass || gate_report !== null || !book_dir) : (pdf !== null || pages !== 0))
    || (why !== undefined && typeof why !== 'string')) return;
  return { ok, pdf, pages, qc_pass, gate_report, book_dir, ...(why === undefined ? {} : { why }), ...(unchecked ? { unchecked } : {}),
    ...(missing.length ? { missing_pictures: missing, note: BOOK_PICTURES_MISSING(missing) } : {}) };
}

function rendererJson(stdout: string): unknown {
  try { return JSON.parse(stdout); } catch { return undefined; }
}

export async function probeBookforgePdf(pieces?: BookforgePieces): Promise<string | null> {
  const start = await bookforgeStart(['-c', PYTHON_310], pieces);
  if ('why' in start) return start.why;
  // Windows: Elanous' Python is here, and the first book brings Typst and the package; the check fetches nothing.
  if ((pieces?.platform ?? process.platform) === 'win32') return null;
  const run = await runBoundedBookforgeProcess(start.command, [...start.lead, manuscriptRenderer, '--probe'], undefined, 30_000);
  const result = record(rendererJson(run.stdout));
  if (!run.error && run.status === 0 && result?.ok === true) return null;
  return typeof result?.why === 'string' ? result.why
    : run.error?.message ?? (run.stderr.trim() || 'Bookforge dependency check failed');
}

function manuscriptIdentity(path: string, root = true): unknown {
  const stat = statSync(path);
  if (stat.isFile()) return hashContent(readFileSync(path));
  if (!stat.isDirectory()) throw new Error('Bookforge source is not a regular file or directory');
  return readdirSync(path).sort()
    .filter(name => !root || (!['draft', 'final', 'gate-report.json', '.bookforge-render.lock'].includes(name)
      && !name.startsWith('.bookforge-stage-')))
    .map(name => {
      const entry = join(path, name);
      if (lstatSync(entry).isSymbolicLink() && statSync(entry).isDirectory())
        throw new Error('Bookforge source directory contains a directory symlink');
      return [name, manuscriptIdentity(entry, false)];
    });
}

const PICTURE_TYPES = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp'];

/** The pictures a manuscript names, for the receipt key: a found one by its name and content, a missing one by its name.
 *  A person who changes only a picture, or adds the one that was missing, gets a new book, not the stored one.
 *  The same rule as `place_pictures` in skills/bookforge/render_manuscript.py (a real file inside the manuscript's folder;
 *  no link out of it, no absolute path, no address); it reads a little more (code blocks too), which only makes the key finer. */
export function manuscriptPictures(manuscript: string): unknown {
  if (!statSync(manuscript).isFile()) return [];
  const root = realpathSync(dirname(manuscript)), text = readFileSync(manuscript, 'utf8');
  const targets = [...text.matchAll(/!\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)/g), ...text.matchAll(/^ {0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/gm)]
    .map(match => match[1]!.replace(/^<|>$/g, ''));
  return [...new Set(targets)].sort().map(target => {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || /^(\/|\\)/.test(target)) return [target, null];
    try {
      const real = realpathSync(resolve(root, decodeURIComponent(target)));
      const inside = real === root || real.startsWith(root + sep);
      return [target, inside && statSync(real).isFile() && PICTURE_TYPES.includes(extname(real).toLowerCase()) ? hashContent(readFileSync(real)) : null];
    } catch { return [target, null]; }
  });
}

function pdfArtifacts(result: BookforgePdfResult): string | undefined {
  try {
    if (result.pdf && result.gate_report)
      return actionKey('pdf-artifacts', [manuscriptIdentity(result.pdf), manuscriptIdentity(result.gate_report)]);
  } catch { /* A missing or replaced output requires a fresh render. */ }
}

export function createBookforgePdfRegistry(pluginRoot: string,
  render = runBoundedBookforgeProcess, receiptRoot?: string, pieces?: BookforgePieces,
  windows: (python: string, host: BookforgeWindowsHost) => ReturnType<typeof bookforgeOnWindows> = bookforgeOnWindows): GraphCapabilityRegistry {
  if (!isAbsolute(pluginRoot)) throw new Error('bookforge plugin root must be absolute');
  const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: PDF_CONTRACT, input: { type: 'object' }, output: { type: 'object' },
  });
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'bookforge-pdf', provides: [PDF_CONTRACT], tier: 'free',
    async invoke(context) {
      const input = record(context.graphInput);
      const bookDir = typeof input?.outDir === 'string' && isAbsolute(input.outDir) ? resolve(input.outDir, 'book') : null;
      if (context.requires !== PDF_CONTRACT || !input) {
        const why = 'Bookforge graph input missing';
        return { ok: true, outcome: 'failed', result: bookforgePdfFailure(why, bookDir), error: why };
      }
      // The dashboard graph route adds its execution context to tool arguments.
      const { context: _routeContext, ...request } = input;
      const renderPdf = async () => {
        const start = await bookforgeStart(['-c', PYTHON_310], pieces, python => windows(python, windowsHost(context)));
        // A missing piece is a delivered answer, like a refusal of the renderer itself.
        if ('why' in start) return { ok: true, outcome: 'failed', result: bookforgePdfFailure(start.why, bookDir), error: start.why,
          evidence: { exit: null, aborted: false } };
        const run = await render(start.command,
          [...start.lead, manuscriptRenderer, '--input', JSON.stringify(request)], context.signal, 18 * 60_000, start.env);
        const parsed = bookforgePdfResult(rendererJson(run.stdout));
        // Made, not checked: the book is delivered with its sentence; it is neither ok nor a failure of the run.
        if (!run.error && !run.aborted && parsed?.unchecked && run.status !== 0)
          return { ok: true, outcome: 'done', result: { ...parsed, why: BOOK_NOT_CHECKED() }, evidence: { exit: run.status, aborted: false } };
        const result = !run.error && !run.aborted && parsed && (run.status === 0) === parsed.ok
          ? parsed : bookforgePdfFailure(run.error?.message ?? 'Bookforge renderer returned no valid result', bookDir);
        // A render or QC refusal is a delivered result. Transport failure would discard the payload.
        return { ok: true, outcome: result.ok ? 'done' : 'failed', result,
          ...(result.why === undefined ? {} : { error: result.why }), evidence: { exit: run.status, aborted: run.aborted } };
      };
      const manuscript = request.manuscript;
      if (!bookDir || typeof manuscript !== 'string' || !isAbsolute(manuscript)) return renderPdf();
      let source: string;
      let project: string;
      try {
        source = realpathSync(manuscript);
        project = statSync(source).isDirectory() ? source : bookDir;
      } catch { return renderPdf(); }
      const idempotencyKey = actionKey('pdf', {
        owner: context.verifiedOwnerId, request, source: manuscriptIdentity(source), pictures: manuscriptPictures(source),
      });
      const path = join(receiptRoot ?? join(elanousStateRoot(), 'graph-action-receipts'), `${actionKey('pdf-project', project)}.json`);
      const receipt = (result: BookforgePdfResult) => ({ ok: true, outcome: 'done', result,
        evidence: { exit: 0, aborted: false, idempotencyKey, effectId: result.pdf } });
      return await withActionReceipt(path, stored => {
        const saved = record(stored);
        const result = bookforgePdfResult(saved?.result);
        if (saved?.idempotencyKey === idempotencyKey && result?.ok &&
          typeof saved.artifacts === 'string' && pdfArtifacts(result) === saved.artifacts) return receipt(result);
      }, async commit => {
        const executed = await renderPdf();
        if (!executed.result.ok) return executed;
        const artifacts = pdfArtifacts(executed.result);
        if (!artifacts) throw new Error('Bookforge artifacts unavailable for receipt');
        commit({ idempotencyKey, artifacts, result: executed.result });
        return receipt(executed.result);
      });
    },
  });
}
