import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspectPregate, type PregateTarget } from './install.js';

/** Run on every HQ rail-watch tick, including a repeated SHA. Never use moving main as the installed pin. */
export function watchPregate(target: PregateTarget, stateRoot: string, installed: string | null) {
  const dir = join(stateRoot, 'land-graph');
  const alert = join(dir, 'pregate-runtime.alert');
  let issue: string | undefined;
  const byHand = existsSync(join(target.runtimeDir, 'pregate.py')) && !existsSync(join(target.runtimeDir, 'pregate.py.revision'));
  if (byHand) issue = 'Pregate runtime was put there by hand and no rail keeps it up to date';
  else try {
    const version = readFileSync(join(target.runtimeDir, 'pregate.py.revision'), 'utf8').trim();
    if (!installed || !/^[0-9a-f]{7,40}$/i.test(installed) || !version.startsWith(installed.toLowerCase())) {
      issue = 'Pregate revision differs from installed rail or install identity is missing';
    } else {
      const report = inspectPregate(target.repo, target.runtimeDir, version);
      if (!report.ok) issue = report.line;
    }
  } catch {
    issue = 'Pregate runtime unmeasured. Check the rail revision and HQ runtime directory.';
  }
  if (!issue) {
    rmSync(alert, { force: true });
    return { ok: true };
  }
  const message = '[rail-watch] ' + issue + ' at ' + (byHand ? target.runtimeDir : installed ?? 'unknown') + '. Inspect doctor pregate-runtime before the next rail.';
  if (!existsSync(alert) || readFileSync(alert, 'utf8') !== message) {
    target.notify(message);
    mkdirSync(dir, { recursive: true });
    writeFileSync(alert, message);
  }
  return { ok: byHand, issue };   // said once; it is no fault of the build this watch looks at
}
