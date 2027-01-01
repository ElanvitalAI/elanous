// BOOK-ON-WINDOWS-MADE-NOT-CHECKED — S: the book renderer needs Typst and markdown-it-py; a Windows PC has neither after the first run.
// C: making a book stopped at the first missing piece. Q: who brings them, when, from where? A: the first book does, once:
// Typst from its release page and the package from PyPI, each with the SHA-256 written in graphs/policies/bookforge-windows.yaml
// and skills/bookforge/requirements-windows.txt, into Elanous' own folder. A piece is built in a staging folder and moved into
// place by one rename, so a cancelled or broken fetch leaves nothing that a later try would trust.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { parse } from 'yaml';
import { elanousVenvDir } from '../python/resolve-python.js';
import { runtimeRoot } from '../instance/cli-bin.js';

export type BookforgeRun = (command: string, args: readonly string[], env: NodeJS.ProcessEnv, signal: AbortSignal | undefined, timeoutMs: number) =>
  Promise<{ code: number | null; aborted: boolean }>;
export interface BookforgeWindowsHost {
  env?: NodeJS.ProcessEnv; home: string; signal?: AbortSignal;
  /** the one line the person reads while pieces are fetched */
  say?: (line: string) => void;
  run?: BookforgeRun; exists?: (path: string) => boolean; which?: (name: string) => string | null;
  /** can Elanous' Python import this module, with our folder on its path? */
  imports?: (python: string, module: string, env: NodeJS.ProcessEnv) => Promise<boolean>;
  readPolicy?: (file: string) => string; locale?: string;
}
export type BookforgeWindowsReady = { ok: true; env: NodeJS.ProcessEnv; checked: boolean } | { ok: false; why: string };

type Policy = { typst: { version: string; url: string; sha256: string; bytes: number; folder: string }; packages: { file: string; bytes: number }; step_timeout_ms: number; connect_timeout_s: number };

function policy(read = (file: string) => readFileSync(file, 'utf8')): Policy {
  const p = parse(read(join(runtimeRoot(), 'graphs', 'policies', 'bookforge-windows.yaml'))) as Policy;
  if (!/^https:\/\/github\.com\/typst\/typst\/releases\/download\//.test(p?.typst?.url ?? '') || !/^[a-f0-9]{64}$/.test(p.typst.sha256)
    || !/^[\w.-]+$/.test(p.typst.folder) || !/^[\w.]+$/.test(p.typst.version) || !(p.typst.bytes > 0) || !(p.packages?.bytes > 0)
    || typeof p.packages.file !== 'string' || !(p.step_timeout_ms > 0) || !(p.connect_timeout_s > 0)) throw new Error('bookforge-windows.yaml is not readable');
  return p;
}

const words = (locale: string) => locale.toLowerCase().startsWith('ko') ? {
  preparing: (mb: number) => `책 만들기 준비 중 · 약 ${mb} MB`,
  fetching: (piece: string) => `${piece} 받는 중…`,
  failed: (piece: string) => `책 만들기에 필요한 ${piece}을(를) 받지 못했어요. 인터넷 연결을 확인하고 다시 해 주세요. 엘라누스의 다른 기능은 그대로 쓸 수 있어요.`,
  cancelled: '책 만들기 준비를 멈췄어요. 다시 하면 처음부터 받아요.',
  cannotStart: '이 컴퓨터에서 책을 조판하는 프로그램(Typst)이 시작되지 않았어요. 책 만들기는 아직 쓸 수 없어요. 엘라누스의 다른 기능은 그대로 쓸 수 있어요.',
} : {
  preparing: (mb: number) => `Getting ready to make books · about ${mb} MB`,
  fetching: (piece: string) => `Getting ${piece}…`,
  failed: (piece: string) => `Could not get ${piece}, which making a book needs. Check the internet connection and try again. Everything else in Elanous works.`,
  cancelled: 'Stopped getting ready to make books. Trying again starts the download anew.',
  cannotStart: 'The program that typesets books (Typst) did not start on this computer. Making books is not available here yet. Everything else in Elanous works.',
};

/** Ends the whole tree of a child: a download or an installer must not outlive a cancelled book. */
export const bookforgeRun: BookforgeRun = (command, args, env, signal, timeoutMs) => new Promise(done => {
  const limit = AbortSignal.timeout(timeoutMs);
  const bound = signal ? AbortSignal.any([signal, limit]) : limit;
  if (bound.aborted) { done({ code: null, aborted: true }); return; }
  const child = spawn(command, [...args], { env, stdio: 'ignore', windowsHide: true });
  const end = () => {
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
    else child.kill('SIGKILL');
  };
  bound.addEventListener('abort', end, { once: true });
  child.on('error', () => { bound.removeEventListener('abort', end); done({ code: null, aborted: bound.aborted }); });
  child.on('close', code => { bound.removeEventListener('abort', end); done({ code: bound.aborted ? null : code, aborted: bound.aborted }); });
});

/** Asked with -I, so that nothing of the person's own Python setup answers; our folder is put on the path by hand. The
 *  renderer itself starts WITHOUT -I and finds the folder through PYTHONPATH (both are tried with a real Python in the test). */
export const bookforgeImports = (run: BookforgeRun, signal?: AbortSignal) => async (python: string, module: string, env: NodeJS.ProcessEnv) =>
  (await run(python, ['-I', '-c', `import sys, importlib.util as u\nsys.path[:0] = [p for p in sys.argv[2].split(';') if p]\nsys.exit(0 if u.find_spec(sys.argv[1]) else 1)`, module, env.PYTHONPATH ?? ''], env, signal, 10_000)).code === 0; // not-policy: an import check answers in under a second; ten allow a virus scan of a fresh folder

/** Windows keeps the search path under any spelling of «Path». */
function withPath(env: NodeJS.ProcessEnv, dir: string, last = false): NodeJS.ProcessEnv {
  const key = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'PATH';
  return { ...env, [key]: !env[key] ? dir : last ? `${env[key]};${dir}` : `${dir};${env[key]}` };
}

/** What a book on this Windows PC runs with. Fetches what is missing, once; says one line while it does. */
export async function bookforgeOnWindows(python: string, host: BookforgeWindowsHost): Promise<BookforgeWindowsReady> {
  const env = host.env ?? process.env, exists = host.exists ?? existsSync, run = host.run ?? bookforgeRun;
  const say = words(host.locale ?? Intl.DateTimeFormat().resolvedOptions().locale);
  const p = policy(host.readPolicy);
  const posixHome = host.home.startsWith('/');   // a test mounts the Windows home under a POSIX folder
  const path = posixHome ? { join } : win32;
  const base = path.join(elanousVenvDir(env, host.home, posixHome ? 'linux' : 'win32'), '..', '..', 'bookforge');
  const requirements = join(runtimeRoot(), p.packages.file);
  const typstDir = path.join(base, `typst-${p.typst.version}`), typstExe = path.join(typstDir, 'typst.exe');
  const site = path.join(base, `site-${createHash('sha256').update((host.readPolicy ?? ((file: string) => readFileSync(file, 'utf8')))(requirements)).digest('hex').slice(0, 12)}`); // not-policy: twelve hex digits name a version of the list
  const own = exists(typstExe) ? typstExe : (host.which ?? (name => Bun.which(name)))('typst');
  let child: NodeJS.ProcessEnv = { ...env, PYTHONUTF8: '1', PYTHONPATH: env.PYTHONPATH ? `${site};${env.PYTHONPATH}` : site };
  const imports = host.imports ?? bookforgeImports(run, host.signal);
  const needPackages = !exists(path.join(site, '.ready')) && !(await imports(python, 'markdown_it', child));
  if (!own || needPackages) {
    host.say?.(say.preparing(Math.max(1, Math.round(((own ? 0 : p.typst.bytes) + (needPackages ? p.packages.bytes : 0)) / 1_000_000)))); // not-policy: bytes in a megabyte
    mkdirSync(base, { recursive: true });
    const stage = mkdtempSync(path.join(base, '.stage-'));
    const step = async (piece: string, command: string, args: readonly string[]): Promise<string | null> => {
      const r = await run(command, args, child, host.signal, p.step_timeout_ms);
      return r.aborted && host.signal?.aborted ? say.cancelled : r.code === 0 ? null : say.failed(piece);
    };
    try {
      if (!own) {
        const zip = path.join(stage, 'typst.zip'), out = path.join(stage, 'typst');
        mkdirSync(out);
        host.say?.(say.fetching('Typst'));
        const why = await step('Typst', 'curl.exe', ['-q', '-fsSL', '--proto', '=https', '--connect-timeout', String(p.connect_timeout_s), '-o', zip, p.typst.url]);
        if (why) return { ok: false, why };
        if (createHash('sha256').update(readFileSync(zip)).digest('hex') !== p.typst.sha256) return { ok: false, why: say.failed('Typst') };
        // Windows 10 and later carry tar.exe, which reads zip files.
        const unpacked = await step('Typst', 'tar.exe', ['-xf', zip, '-C', out]);
        if (unpacked) return { ok: false, why: unpacked };
        if (!exists(path.join(out, p.typst.folder, 'typst.exe'))) return { ok: false, why: say.failed('Typst') };
        if (!exists(typstExe)) renameSync(path.join(out, p.typst.folder), typstDir);
      }
      if (needPackages) {
        const out = path.join(stage, 'site');
        host.say?.(say.fetching('markdown-it-py'));
        const why = await step('markdown-it-py', python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--quiet',
          '--retries', '1', '--timeout', String(p.connect_timeout_s), // not-policy: one more try; pip's limit is per answer, not for the whole download
          '--no-deps', '--require-hashes', '--only-binary=:all:', '--target', out, '-r', requirements]);
        if (why) return { ok: false, why };
        writeFileSync(path.join(out, '.ready'), '');
        if (!exists(site)) renameSync(out, site);
      }
    } catch { return { ok: false, why: say.failed(own ? 'markdown-it-py' : 'Typst') }; }
    // A staging folder that a scanner still holds is left; nothing reads it again.
    finally { try { rmSync(stage, { recursive: true, force: true }); } catch { /* left behind */ } }
  }
  const typst = own ?? typstExe;
  child = withPath(child, typst.slice(0, Math.max(typst.lastIndexOf('\\'), typst.lastIndexOf('/'))));
  // A book is ready only when Typst really starts. On a fresh Windows 11 it did not (12-30, exit 0xC0000135): typst.exe needs
  // vcruntime140.dll, which that Windows does not carry. The Python that Elanous' own setup put on this PC holds that file
  // beside its python.exe; its folder goes LAST on the child's search path (nothing is fetched, copied or installed, and no
  // other program is found there first). Where even that does not help, the person reads why, not a wrong version sentence.
  const starts = async (env: NodeJS.ProcessEnv) => (await run(typst, ['--version'], env, host.signal, 10_000)).code === 0; // not-policy: printing a version takes well under a second
  if (!(await starts(child))) {
    const note = path.join(base, 'python-home.txt');
    let home = '';
    try {
      mkdirSync(base, { recursive: true });
      await run(python, ['-I', '-c', "import sys\nopen(sys.argv[1], 'w', encoding='utf-8').write(sys.base_prefix)", note], child, host.signal, 10_000); // not-policy: one line of Python
      home = (host.readPolicy ?? ((file: string) => readFileSync(file, 'utf8')))(note).trim();
    } catch { /* no folder to add */ }
    if (host.signal?.aborted) return { ok: false, why: say.cancelled };
    if (!home || /[;"\r\n]/.test(home)) return { ok: false, why: say.cannotStart };
    child = withPath(child, home, true);
    if (!(await starts(child))) return { ok: false, why: host.signal?.aborted ? say.cancelled : say.cannotStart };
  }
  // The quality gate reads the PDF with PyMuPDF, which Elanous does not bring to this PC. Where the person has it, the gate runs.
  const checked = await imports(python, 'pymupdf', child);
  return { ok: true, env: checked ? child : { ...child, BOOKFORGE_GATE: 'off' }, checked };
}
