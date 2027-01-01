// SERVICE-IN-ONE-FILE — the Windows app installs the service twice: as source, and as one script made when the app was built
// (apps/desktop/scripts/service-file.ts). `nexus run` and the commands of the first setup start in the script, because Windows' virus scanner
// reads every source file when it is first opened (63–129 s before the service answers, 10–11 s from one file).
// Three faces: observe = `oneFile` in runtime.json, «one file» in `nexus status`, and service/tries · judge = the sum below, and whether the start before this one lived · heal =
// no file, a changed file, or three starts in a row that ended within a minute = the source runs as before, for a day.
// Off: ELANOUS_SERVICE_FILE=0. Our own machines have no such file (they compile after an install: directory-lease.ts).
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ErrorReportDeps } from '../error-report/report.js';

export const SERVICE_FILE = 'service/elanous.js', SERVICE_READY = 'service/ready.json', SERVICE_TRIES = 'service/tries';
export const SERVICE_FAILURE = 'service/failure.json';
export interface ServiceReady { bytes: number; sha256: string }
/** The commands that start in the file, by their first words: the ones that read most of the source. The light ones (`secret site`, `nexus show`) open few files and stay.
 *  The account screen's commands (`secret backup …`, `secret list`, `member …`) are light too, 0.6–1 s slower in the file, but the screen waits for them:
 *  right after Windows' virus scanner starts over (its settings or its list changed) one of them took 95 s from the source. */
export const SERVICE_COMMANDS = ['nexus run', 'onboarding', 'doctor', 'ai', 'secret backup', 'secret list', 'member'];
const LIVED_MS = 60_000, MOST_TRIES = 3;

/** `--config-dir X nexus run` (a service that puts itself in the background: src/cli/bg-launch.ts) is `nexus run`. */
const words = (argv: readonly string[]): readonly string[] => { let i = 2; while (argv[i] === '--config-dir' || argv[i] === '--test-state-dir') i += 2; return argv.slice(i); };
export const serviceMayFallback = (argv: readonly string[] = process.argv): boolean => ['doctor', 'onboarding', 'ai'].includes(words(argv)[0] ?? '');

type InFile = { __elnService?: string; __elnServiceTry?: () => void; __elnServiceFallback?: boolean; __elnServiceStarted?: boolean };

/** Fixed vocabulary: arbitrary exception messages may contain paths, names or credentials. */
function safeFailure(error: unknown): string {
  const code = (error && typeof error === 'object' && 'code' in error) ? (error as { code?: unknown }).code : undefined;
  if (code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND') return 'Service file failed: module not found.';
  if (code === 'EACCES' || code === 'EPERM') return 'Service file failed: permission denied.';
  return 'Service file ended early; error details unavailable or withheld for privacy.';
}
export const serviceFileFallback = (): boolean => (globalThis as InFile).__elnServiceFallback === true;

/** Record once per fallback episode using the existing consent-gated crash diagnostics. */
export async function recordServiceFallback(packageBin: string, deps: ErrorReportDeps = {}): Promise<void> {
  if (!serviceFileFallback()) return;
  const root = resolve(packageBin, '..'), marker = join(root, 'service/fallback-recorded');
  try {
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  } catch { return; }
  let message = 'Service file ended early; cause unknown (including possible shutdown).';
  try {
    const failure = JSON.parse(readFileSync(join(root, SERVICE_FAILURE), 'utf8')) as { message?: unknown };
    if (typeof failure.message === 'string' && [safeFailure(null), safeFailure({ code: 'EACCES' }), safeFailure({ code: 'MODULE_NOT_FOUND' })].includes(failure.message)) message = failure.message;
  } catch { /* no captured error: do not infer a crash */ }
  try {
    const { captureFatal } = await import('../error-report/report.js');
    captureFatal(new Error(message), { ...deps, surface: 'daemon', anonymous: true, localMessage: message });
  } catch { rmSync(marker, { force: true }); }
}


export const inServiceFile = (): boolean => (globalThis as InFile).__elnService !== undefined;

/** This start ended because another service runs already: that says nothing about the file. */
export const serviceRunsAlready = (): void => (globalThis as InFile).__elnServiceTry?.();

/** The file this call goes on in · null = the source. */
export function serviceFile(packageBin: string, argv: readonly string[] = process.argv, env: Record<string, string | undefined> = process.env): string | null {
  const root = resolve(packageBin, '..');
  if ((globalThis as InFile).__elnService || env.ELANOUS_SERVICE_FILE === '0' || !SERVICE_COMMANDS.some(c => c.split(' ').every((word, i) => words(argv)[i] === word))) return null;
  try {
    const ready = JSON.parse(readFileSync(join(root, SERVICE_READY), 'utf8')) as ServiceReady, file = join(root, SERVICE_FILE), bytes = readFileSync(file);
    if (tries(root) >= MOST_TRIES) {
      if (words(argv)[0] === 'nexus' && words(argv)[1] === 'run') (globalThis as InFile).__elnServiceFallback = true;
      return null;
    }
    if (bytes.length !== ready.bytes || createHash('sha256').update(bytes).digest('hex') !== ready.sha256) return null;
    return file;
  } catch { return null; } // not made, or cut short
}

/** Starts in a row that ended early, of the last day: a PC switched off three times in the first minute gets the file back. */
const tries = (root: string): number => { const note = join(root, SERVICE_TRIES); try { return Date.now() - statSync(note).mtimeMs < 86_400_000 ? Number(readFileSync(note, 'utf8')) || 0 : 0; } catch { return 0; } };

/** Go on in the file. A service counts as started when it lives for a minute; until then its start is written down, however it ends, and three such starts in a row end the file's use. */
export async function runServiceFile(packageBin: string, file: string, argv: readonly string[] = process.argv): Promise<boolean> {
  const root = resolve(packageBin, '..'), note = join(root, SERVICE_TRIES);
  (globalThis as InFile).__elnService = root;
  if (words(argv)[0] === 'nexus') {
    const before = tries(root), write = (n: number): void => { try { if (n) writeFileSync(note, String(n)); else rmSync(note, { force: true }); } catch { /* a read-only install: no count */ } };
    try {
      if (before === 0) rmSync(join(root, 'service/fallback-recorded'), { force: true });
      // An earlier exception must not be attributed to a later power-off.
      rmSync(join(root, SERVICE_FAILURE), { force: true });
    } catch { /* best effort */ }
    write(before + 1);
    (globalThis as InFile).__elnServiceTry = () => write(before);
    setTimeout(() => write(0), LIVED_MS).unref();
  }
  try { await import(file); return true; } catch (error) {
    try { writeFileSync(join(root, SERVICE_FAILURE), JSON.stringify({ message: safeFailure(error) }), { mode: 0o600 }); } catch { /* best effort */ }
    if (serviceMayFallback(argv) && !(globalThis as InFile).__elnServiceStarted) {
      delete (globalThis as InFile).__elnService;
      return false;
    }
    throw error;
  }
}
