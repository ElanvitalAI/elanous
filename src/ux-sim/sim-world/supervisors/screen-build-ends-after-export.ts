import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runStaticBuild } from '../../../../apps/pwa/scripts/static-generation.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'SCREEN-BUILD-ENDS-AFTER-EXPORT';
const INSTALLED_COMMIT = '0123456789abcdef0123456789abcdef01234567';
const FIVE_MINUTES_MS = 300_000;

function fixture(universeRoot: string, name: string, oldScreen: string): { repo: string; appDir: string } {
  const repo = join(universeRoot, name);
  const appDir = join(repo, 'apps', 'pwa');
  for (const directory of [
    'src/version', 'scripts', 'skills/omni-crawl', 'scenarios', 'catalog', 'docs/profiles', 'plugins',
    'apps/desktop/src/design', 'graphs/policies', 'graphs/hands', 'node_modules', 'apps/pwa/out',
  ]) mkdirSync(join(repo, directory), { recursive: true });
  writeFileSync(join(repo, 'src/version/packed-revision.json'), JSON.stringify({ commit: INSTALLED_COMMIT }));
  writeFileSync(join(appDir, 'out/index.html'), `<html>${oldScreen}</html>`);
  return { repo, appDir };
}

function writeExport(stagedApp: string, label: string): void {
  const out = join(stagedApp, 'out');
  mkdirSync(join(out, '_next'), { recursive: true });
  mkdirSync(join(out, 'term'), { recursive: true });
  writeFileSync(join(out, 'index.html'), `<html>${label}</html>`);
  writeFileSync(join(out, 'term/index.html'), `<html>${label}-term</html>`);
  writeFileSync(join(out, '_next/asset.js'), label);
}

function timeoutError(): NodeJS.ErrnoException {
  const error = new Error('simulated Next.js process stuck after export') as NodeJS.ErrnoException;
  error.code = 'ETIMEDOUT';
  return error;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A stalled screen export retries once, installs its commit, and preserves old screens if retry stalls',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const failures: string[] = [];
    const log: string[] = [];
    const originalWarn = console.warn;
    const originalError = console.error;
    console.warn = (...args: unknown[]) => log.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => log.push(args.map(String).join(' '));

    let firstAttempts = 0;
    let seenTimeoutMs = 0;
    let staleFilesRemoved = false;
    try {
      ctx.recorder.step('simulate-export-written-but-process-stuck');
      const successFixture = fixture(ctx.universeRoot, 'retry-success', 'old-installed-screens');
      try {
        await runStaticBuild(successFixture.appDir, {
          runBuild(_appDir, _stagedRepo, stagedApp, timeoutMs) {
            seenTimeoutMs = timeoutMs;
            firstAttempts++;
            if (firstAttempts === 1) {
              mkdirSync(join(stagedApp, 'out'), { recursive: true });
              writeFileSync(join(stagedApp, 'out/index.html'), '<html>partial-stale-export</html>');
              mkdirSync(join(stagedApp, '.next'), { recursive: true });
              writeFileSync(join(stagedApp, '.next/partial'), 'stale cache');
              throw timeoutError();
            }
            staleFilesRemoved = !existsSync(join(stagedApp, 'out')) && !existsSync(join(stagedApp, '.next'));
            writeExport(stagedApp, 'fresh-installed-screens');
            return 0;
          },
        });
      } catch (error) {
        failures.push(`retry path threw: ${error instanceof Error ? error.message : String(error)}`);
      }
      let installedHtml = '';
      let installedCommit = false;
      try {
        installedHtml = readFileSync(join(successFixture.appDir, 'out/index.html'), 'utf8');
        const installedMarker = JSON.parse(readFileSync(join(successFixture.appDir, 'out/elanous-pwa-build.json'), 'utf8')) as { commit?: unknown };
        installedCommit = installedMarker.commit === INSTALLED_COMMIT;
      } catch {
        // A missing/invalid installed output is a failed scene check, never an implicit pass.
      }
      const retryCount = firstAttempts === 2;
      const bounded = seenTimeoutMs === FIVE_MINUTES_MS;
      const freshInstall = staleFilesRemoved && installedHtml.includes('fresh-installed-screens');
      const reasonRecorded = log.includes('PWA screen build attempt 1 timed out after 300000ms; retrying once');
      const c1 = retryCount && bounded && freshInstall && installedCommit && reasonRecorded;
      ctx.recorder.event('screen-build.export-hung', { synthetic: true, exportWritten: true, processStuck: true });
      ctx.recorder.event('screen-build.retry-install', {
        check: 'C1', attempts: firstAttempts, timeoutMs: seenTimeoutMs, staleFilesRemoved,
        freshInstall, installedCommit, reasonRecorded, pass: c1,
      });
      if (!c1) failures.push('C1: hung export must retry once within 300000ms, discard partial files, install fresh screens with the packaged commit, and record the timeout reason');

      ctx.recorder.step('simulate-second-export-stuck');
      const preserveFixture = fixture(ctx.universeRoot, 'retry-fails', 'known-good-old-screens');
      let secondAttempts = 0;
      let ownerNotice = false;
      try {
        await runStaticBuild(preserveFixture.appDir, {
          runBuild(_appDir, _stagedRepo, _stagedApp, timeoutMs) {
            seenTimeoutMs = timeoutMs;
            secondAttempts++;
            throw timeoutError();
          },
        });
      } catch (error) {
        ownerNotice = error instanceof Error && error.message === 'PWA screen build attempt 2 timed out after 300000ms; keeping the previously installed screens';
      }
      const oldScreensKept = readFileSync(join(preserveFixture.appDir, 'out/index.html'), 'utf8') === '<html>known-good-old-screens</html>';
      const e1 = secondAttempts === 2 && oldScreensKept && ownerNotice &&
        log.includes('PWA screen build attempt 2 timed out after 300000ms; keeping the previously installed screens');
      ctx.recorder.event('screen-build.retry-preserves-old', {
        check: 'E1', attempts: secondAttempts, oldScreensKept, ownerNotice, pass: e1,
      });
      if (!e1) failures.push('E1: second timeout must stop after the retry, preserve old installed screens, and report the reason to the owner');

      const pass = c1 && e1;
      ctx.recorder.event('done-when', { cell: CELL, synthetic: true, pass, checks: { C1: c1, E1: e1 } });
      return pass ? { ok: true } : { ok: false, diff: failures.join('\n') };
    } finally {
      console.warn = originalWarn;
      console.error = originalError;
      rmSync(join(ctx.universeRoot, 'retry-success'), { recursive: true, force: true });
      rmSync(join(ctx.universeRoot, 'retry-fails'), { recursive: true, force: true });
    }
  },
}];
