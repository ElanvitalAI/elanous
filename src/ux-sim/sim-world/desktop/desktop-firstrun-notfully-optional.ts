import { readFileSync } from 'node:fs';
import { showStartupDoctorWarning } from '../../../../apps/desktop/src/startup-diagnostics.js';
import { runDoctor } from '../../../cli/doctor-cli.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { SimWorldScenario } from '../types.js';

async function startup(code: number | null, stdout: string, detail = '', firstRun = true) {
  const sheets: string[] = [];
  const lines: string[] = [];
  let marks = 0;
  await showStartupDoctorWarning(firstRun, detail, async () => ({ code, stdout }), () => { marks++; },
    async sheet => { sheets.push(sheet.detail); return { response: 2 }; }, () => false,
    undefined, undefined, () => false, line => lines.push(line));
  return { sheets, lines, marks };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FIRSTRUN-NOTFULLY-OPTIONAL',
  title: 'First launch defers optional setup and recognizes the pinned Bun runtime',
  async run({ recorder }) {
    const later = 'Some optional parts of Elanous are still being set up. You can finish them later with Fix it.';
    for (const [label, code, stdout] of [
      ['optional', 1, JSON.stringify({ ok: false, requiredMissing: [], externalCommands: [{ name: 'extra', tier: 'capability', status: 'missing' }] })],
      ['incomplete', 1, '{"ok":false,"winNativeCapsError":"pending"}'],
      ['installing', null, 'still installing'],
    ] as const) {
      const { sheets, lines, marks } = await startup(code, stdout);
      if (sheets.length || lines.length !== 1 || lines[0] !== later || marks !== (code === null ? 0 : 1)) {
        return { ok: false, diff: `case 1 ${label}: sheets=${sheets.length} status=${lines.length} marks=${marks}` };
      }
      recorder.event('desktop.setup-later', { label, sheets: sheets.length, lines: lines.length, marks });
    }

    const required = await startup(1, '{"ok":true,"requiredMissing":["some-tool"],"path":"/private/runtime"}');
    if (required.sheets.length !== 1 || required.lines.length || !required.sheets[0]?.includes('some-tool is not installed')
      || /found something|[{}]|private|requiredMissing/.test(required.sheets[0])) {
      return { ok: false, diff: `required item: ${JSON.stringify(required)}` };
    }
    for (const [detail, words] of [['Daemon: offline', 'background service'], ['Quarantine: blocked', 'macOS is blocking'],
      ['Window: offline', 'window did not load']] as const) {
      const result = await startup(0, '{"ok":true}', detail, false);
      if (result.sheets.length !== 1 || !result.sheets[0]?.includes(words) || result.lines.length) {
        return { ok: false, diff: `${detail}: ${JSON.stringify(result)}` };
      }
    }

    const catalog = readFileSync(new URL('../../../../catalog/external-commands.yaml', import.meta.url), 'utf8');
    const report = runDoctor({
      platform: 'win32', env: {} as NodeJS.ProcessEnv, userConfig: {} as UserConfig, readiness: { platform: 'win32', usableLlm: null },
      readFile: path => path.endsWith('.env.example') ? 'EXAMPLE_KEY=' : path.endsWith('external-commands.yaml') ? catalog : '',
      exists: () => false, commandExists: () => false, selfRuntime: () => '/x/bun',
      discoverChromeBinary: () => null, loadNativeModule: () => false,
    });
    const bun = report.externalCommands.find(row => row.name === 'bun');
    if (bun?.status !== 'found' || report.requiredMissing?.length !== 0) {
      return { ok: false, diff: `pinned runtime: ${JSON.stringify({ bun, missing: report.requiredMissing })}` };
    }
    recorder.event('desktop.pinned-runtime', { status: bun.status, requiredMissing: report.requiredMissing });
    return { ok: true };
  },
}];
