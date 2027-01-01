import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { showStartupDoctorWarning, StartupDiagnostics } from '../../../../apps/desktop/src/startup-diagnostics.js';
import type { SimWorldScenario } from '../types.js';

// DESKTOP-FIRST-RUN-NO-SCARY-MODAL — a clean macOS user opened the app before anything was installed and got a
// «Some desktop components could not start» sheet full of internal paths. The setup screen owns that state now.
const internalWords = [/\/Users\//, /\.elanous/, /ELANOUS_BIN/, /launchd/i, /runtime\.json/, /daemon/i, /doctor/i, /Exit:/];

type Sheet = { title: string; message: string; detail: string; buttons: string[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FIRST-RUN-NO-SCARY-MODAL',
  title: 'First launch goes straight to setup; a real failure after install reads in plain words',
  async run({ recorder }) {
    const main = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/main.ts'), 'utf8');
    for (const literal of ['() => setupPageShown,', "ctx.startupDiagnostics.clear('Daemon');\n      if (macUpdated) { void checkDaemon(); return; }\n      if (win) {", 'await showRepairResult(repaired,']) {
      if (!main.includes(literal)) return { ok: false, diff: `Missing desktop wiring: ${literal}` };
    }
    // The cause as the desktop captures it on a clean machine (showNotRunning → StartupDiagnostics.capture).
    const diagnostics = new StartupDiagnostics();
    diagnostics.capture('Daemon', '/Users/person/.elanous/nexus/runtime.json missing; elanous executable not found (ELANOUS_BIN, ~/.local/share/elanous/bin/elanous); launchd not-installed');
    const cause = diagnostics.describe();
    const missingCli = async () => ({ code: null, stdout: '' });

    // 1 · first launch, nothing installed, the setup screen is up → no sheet, no doctor.
    const firstLaunch: Sheet[] = [];
    let doctorRuns = 0;
    await showStartupDoctorWarning(true, cause, async () => { doctorRuns++; return missingCli(); }, () => {},
      async (options) => { firstLaunch.push(options); return { response: 2 }; }, () => false, undefined, undefined, () => true);
    if (firstLaunch.length || doctorRuns) return { ok: false, diff: `first launch showed ${firstLaunch.length} sheet(s), ran doctor ${doctorRuns}×` };

    // 2 · after install, healthy (setup cleared the daemon cause) → no sheet.
    diagnostics.clear('Daemon');
    const healthy: Sheet[] = [];
    await showStartupDoctorWarning(true, diagnostics.describe(), async () => ({ code: 0, stdout: '{"ok":true}' }), () => {},
      async (options) => { healthy.push(options); return { response: 2 }; }, () => false, undefined, undefined, () => false);
    if (healthy.length) return { ok: false, diff: 'healthy machine after install still showed a sheet' };

    // 3 · after install, really broken → plain words, one next action, internals only behind «Show details».
    const broken: Sheet[] = [];
    const choice = await showStartupDoctorWarning(false, cause, async () => ({ code: 1, stdout: '{"ok":false}' }), () => {},
      async (options) => { broken.push(options); return { response: options.buttons.indexOf(broken.length === 1 ? 'Show details' : 'Repair all') }; },
      () => false, undefined, undefined, () => false);
    const front = broken[0];
    if (!front || JSON.stringify(front.buttons) !== '["Fix it","Show details","Not now"]') return { ok: false, diff: `front sheet: ${JSON.stringify(front)}` };
    const leaked = [front.title, front.message, front.detail].flatMap((text) => internalWords.filter((word) => word.test(text)).map(String));
    if (leaked.length) return { ok: false, diff: `front sheet shows internals: ${leaked.join(', ')}` };
    if (!broken[1]?.detail.includes('runtime.json missing') || choice?.response !== 0) {
      return { ok: false, diff: 'technical details or the repair choice were lost behind Show details' };
    }
    recorder.event('desktop.first-run-no-scary-modal', { firstLaunchSheets: 0, healthySheets: 0, brokenFront: front.message, detailsKept: true });
    return { ok: true };
  },
}];
