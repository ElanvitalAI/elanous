/** Type check of apps/desktop: only diagnostics that are not in the baseline fail. It never emits, so the packaged app cannot change.
 *  bun scripts/desktop-typecheck.ts            check
 *  bun scripts/desktop-typecheck.ts --update   rewrite the baseline (refused when it would grow, unless --allow-new) */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTypecheckErrors, tscEnv } from '../src/typecheck-ratchet.js';
import { compareDiagnostics, normalizeDiagnostics, reportOutcome, unavailableOutcome, type ComparisonOutcome, type NormalizedDiagnostic } from './tsc-baseline-comparison.js';

export const DESKTOP_CHECK_CONFIG = 'apps/desktop/tsconfig.check.json';
export const DESKTOP_BASELINE = 'apps/desktop/typecheck-baseline.json';
export type RunCompiler = (root: string) => { status: number | null; output: string };

const compile: RunCompiler = (root) => {
  const run = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--noEmit', '--pretty', 'false', '-p', DESKTOP_CHECK_CONFIG],
    { cwd: root, encoding: 'utf8', env: tscEnv(), maxBuffer: 64 << 20, shell: process.platform === 'win32' });
  return { status: run.status, output: `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? String(run.error) : ''}` };
};

/** Shared source outside the app is judged by the root type check, not twice. */
export function desktopDiagnostics(root: string, run: RunCompiler = compile): NormalizedDiagnostic[] | string {
  const { status, output } = run(root);
  const all = normalizeDiagnostics(parseTypecheckErrors(output), root);
  // 0 = clean, 1 and 2 = it finished and has diagnostics. Anything else (killed, 139) stopped half way: what it printed is not the
  // whole answer, even when every line is known. A Go panic also ends with 2.
  if (status === null || ![0, 1, 2].includes(status) || /^(?:panic:|fatal error:|runtime: )/m.test(output) || (status !== 0 && !all.length)) return `compiler exit ${status}: ${output.trim().slice(-300)}`;
  // Messages name files by absolute path, which arrives here as <root>; the baseline names them from the repository.
  return all.filter((d) => d.file.startsWith('apps/desktop/')).map((d) => ({ ...d, message: d.message.replaceAll('<root>/', '') }));
}

/** Direct dependencies of the app that are not on disk (own folder, or the root folder a hoisted install uses). */
export function missingDependencies(root: string): string[] {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')) as Record<string, Record<string, string>>;
  return Object.keys({ ...dependencies, ...devDependencies })
    .filter((name) => !['apps/desktop/node_modules', 'node_modules'].some((at) => existsSync(join(root, at, name, 'package.json'))));
}

export function checkDesktopTypes(root: string, run: RunCompiler = compile): ComparisonOutcome {
  // Without the app's own packages every import is an error; that says nothing about the change.
  const missing = missingDependencies(root);
  if (missing.length) return unavailableOutcome(`apps/desktop dependencies are not installed: ${missing.join(', ')}`);
  const current = desktopDiagnostics(root, run);
  if (typeof current === 'string') return unavailableOutcome(current);
  return compareDiagnostics(current, JSON.parse(readFileSync(join(root, DESKTOP_BASELINE), 'utf8')) as NormalizedDiagnostic[]);
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const outcome = checkDesktopTypes(root);
  if (process.argv.includes('--update') && outcome.kind !== 'unavailable') {
    if (outcome.added.length && !process.argv.includes('--allow-new')) {
      console.error(`Refused: ${outcome.added.length} new diagnostic(s) would enter the baseline`);
      process.exit(1);
    }
    const next = (desktopDiagnostics(root) as NormalizedDiagnostic[]).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
    writeFileSync(join(root, DESKTOP_BASELINE), `[\n${next.map((d) => '  ' + JSON.stringify(d)).join(',\n')}\n]\n`);
    console.log(`Baseline: ${next.length} diagnostic(s)`);
  } else {
    const { exitCode, lines } = reportOutcome(outcome);
    console.log(lines.join('\n'));
    process.exitCode = exitCode;
  }
}
