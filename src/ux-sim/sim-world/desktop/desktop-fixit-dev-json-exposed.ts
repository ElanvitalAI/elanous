import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { showRepairResult } from '../../../../apps/desktop/src/startup-diagnostics.js';
import type { SimWorldScenario } from '../types.js';

// DESKTOP-FIXIT-DEV-JSON-EXPOSED — first enterprise customer: «Not fully working» → Fix it → «Show details» laid the raw
// `doctor --fix --json` report (braces, paths, ids) on screen. Now: a plain-words list, the report folded behind «Copy diagnostics».
// OP review m2: every line says what is wrong · what it turns off · the next action (C1), and optional items sit apart under
// «Can wait» so the required ones read first (C2).
const developerWords = [/[{}[\]]/, /"\w+":/, /\/opt\//, /\/Library\//, /\.elanous/, /Exit:/, /service-file/, /requiredMissing/, /doctor/i];

type Sheet = { type: string; message: string; detail: string; buttons: string[] };

/** What `elanous doctor --fix --yes --json` prints (doctor-cli.ts: `{ report, plan, results, … }`) as runLocalDoctor wraps it. */
const stillBroken = `Exit: 1\n${JSON.stringify({
  report: { ok: false, requiredMissing: ['git'], credentials: [], externalCommands: [{ name: 'git', tier: 'required', status: 'missing' }, { name: 'ffmpeg', tier: 'capability', status: 'missing' }] },
  plan: { items: [{ id: 'service-file', path: '/Library/LaunchAgents/ai.elanous.plist', action: 'write', status: 'fixable' }], manual: [] },
  results: { items: [{ id: 'service-file', path: '/opt/acme/.elanous/service', action: 'write', status: 'fixable', result: 'failed', reason: 'EACCES' },
    { id: 'rg', path: '/opt/acme/.elanous/bin/rg', action: 'install', status: 'fixable', result: 'failed', reason: 'network' }], exitCode: 1 },
}, null, 2)}`;
const nowHealthy = `Exit: 0\n${JSON.stringify({ report: { ok: true, credentials: [], externalCommands: [] }, plan: { items: [], manual: [] }, results: { items: [], exitCode: 0 } }, null, 2)}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FIXIT-DEV-JSON-EXPOSED',
  title: 'After Fix it the person reads a plain list; the diagnostics are copied, never laid out on screen',
  async run({ recorder }) {
    const main = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/main.ts'), 'utf8');
    if (!/await showRepairResult\(repaired,[\s\S]{0,200}clipboard[\s\S]{0,80}writeText\(text\)/.test(main)) {
      return { ok: false, diff: 'main.ts does not hand the clipboard to showRepairResult' };
    }

    // 1 · repair left problems → plain list + «Copy diagnostics»; choosing it copies the raw report, no sheet shows it.
    const sheets: Sheet[] = [];
    const copied: string[] = [];
    await showRepairResult(stillBroken, async (options) => { sheets.push(options); return { response: options.buttons.length - 1 }; },
      () => false, (text) => { copied.push(text); });
    const front = sheets[0];
    if (!front || front.message !== 'Some problems are still there') return { ok: false, diff: `result sheet: ${JSON.stringify(front)}` };
    if (JSON.stringify(front.buttons) !== '["OK","Copy diagnostics"]') return { ok: false, diff: `result buttons: ${JSON.stringify(front.buttons)}` };
    const leaked = sheets.flatMap((sheet) => [sheet.message, sheet.detail, ...sheet.buttons])
      .flatMap((text) => developerWords.filter((word) => word.test(text)).map(String));
    if (leaked.length) return { ok: false, diff: `developer text on screen: ${[...new Set(leaked)].join(', ')}` };
    const [needs, later = ''] = front.detail.split('\n\nCan wait');
    const bullets = (part: string) => part.split('\n').filter((line) => line.startsWith('• '));
    const list = [...bullets(needs!), ...bullets(later)];
    // C1 — each line: what · what it turns off · the next action
    const notThree = list.filter((line) => line.split(' · ').length !== 3);
    if (notThree.length) return { ok: false, diff: `line without what · impact · next: ${JSON.stringify(notThree)}` };
    const has = (part: string, start: string) => bullets(part).some((line) => line.startsWith(`• ${start}`));
    if (!needs!.startsWith('Needs fixing:') || !has(needs!, 'Git is not installed · code repository features are turned off · Choose Fix it again and Elanous installs it automatically')
      || !has(needs!, 'Elanous could not set up its background service ·')) return { ok: false, diff: `needs fixing: ${JSON.stringify(bullets(needs!))}` };
    // C2 — optional items apart, after the required ones
    if (!has(later, 'ffmpeg is not installed · only the features that use it are off') || !has(later, 'Elanous could not install its search tool ·')
      || has(needs!, 'ffmpeg') || has(needs!, 'Elanous could not install its search tool')) return { ok: false, diff: `can wait: ${JSON.stringify({ needs: bullets(needs!), later: bullets(later) })}` };
    if (copied.length !== 1 || !copied[0]!.includes('/opt/acme/.elanous/service') || !copied[0]!.includes('"requiredMissing"')) {
      return { ok: false, diff: `clipboard: ${JSON.stringify(copied)}` };
    }
    if (sheets[1]?.message !== 'Diagnostics copied') return { ok: false, diff: `copy confirmation: ${JSON.stringify(sheets[1])}` };

    // 2 · a repair that worked reads «fixed» — the --fix report nests the verdict under `report`.
    const healthy: Sheet[] = [];
    await showRepairResult(nowHealthy, async (options) => { healthy.push(options); return { response: 0 }; }, () => false, () => {});
    if (healthy.length !== 1 || healthy[0]!.message !== 'Elanous is fixed') return { ok: false, diff: `healthy repair: ${JSON.stringify(healthy)}` };

    recorder.event('desktop.fixit-dev-json-exposed', { listLines: list.length, canWait: bullets(later).length, copied: true, healthyReadsFixed: true });
    return { ok: true };
  },
}];
