// DESKTOP-COPILOT-FOLDER-PICK — the Copilot goal box takes its folder from the desktop's native folder dialog, Windows-friendly.
// Done when: in the desktop window the goal box shows «Choose…»; it asks the shell (elanous://pick-folder?key=copilot) and the
//            folder the shell answers (on Windows already the WSL view, /mnt/c/…) fills the Folder field.
// Done when: a cancelled dialog says «No folder chosen.» and keeps the field; a browser tab shows no «Choose…» (path field only).
// Done when: a Windows path typed into the box reaches the WSL daemon as the same folder — \\wsl.localhost\<distro>\… starts a
//            run in that folder, and C:\… is read as /mnt/c/… (a missing one is refused naming the folder it looked for).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { __resetCopilotRunsForTest, handleCopilot, type CopilotStartInput } from '../../../nexus/api/copilot-route.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa, textOf } from './overview-render.js';

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @elanous/desktop/0.4.5 Chrome/138.0.7204.97 Electron/37.2.0 Safari/537.36';
const VIEW = '../../../../apps/pwa/src/components/copilot/CopilotView.tsx';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-COPILOT-FOLDER-PICK',
  title: 'Copilot goal box: native folder dialog in the desktop window, Windows paths read as the WSL daemon sees them',
  async run(ctx) {
    const answer = (path: string) => {
      if (path === '/v1/copilot/runs') return { runs: [] };
      if (path === '/v1/copilot/practice') return new Error('404');
      return new Error(`unexpected fake request ${path}`);
    };
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const folderValue = (doc: Document) => (doc.querySelector('input[aria-label="Folder"]') as HTMLInputElement | null)?.value ?? null;

    // 1 · the desktop window: «Choose…» → the shell answers → the field holds the folder
    const page = await renderPwa(VIEW, 'CopilotView', answer, {}, { url: 'http://device/app/copilot/', userAgent: DESKTOP_UA });
    try {
      const opened: string[] = [];
      let answerWith: string | null = '/mnt/d/Work/practice';
      page.window.open = ((url: string) => {
        opened.push(url);
        const key = new URL(url).searchParams.get('key');
        setTimeout(() => page.window.dispatchEvent(new page.window.CustomEvent('elanous-desktop-folder', { detail: { key, path: answerWith } })), 0);
        return null;
      }) as typeof page.window.open;
      const choose = () => page.act(async () => { (page.doc.querySelector('[data-elanous-copilot-choose-folder]') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 5)); });
      const shown = page.doc.querySelector('[data-elanous-copilot-choose-folder]')?.textContent ?? null;
      await choose();
      await page.settle();
      checks.push({ name: 'desktop window: «Choose…» asks the shell and fills the Folder field with its answer',
        ok: shown === 'Choose…' && JSON.stringify(opened) === JSON.stringify(['elanous://pick-folder?key=copilot&list=1']) && folderValue(page.doc) === '/mnt/d/Work/practice',
        observed: { shown, opened, folder: folderValue(page.doc) } });
      answerWith = null;
      await choose();
      await page.settle();
      checks.push({ name: 'a cancelled dialog says so and keeps the field', ok: textOf(page.doc, 'main').includes('No folder chosen.') && folderValue(page.doc) === '/mnt/d/Work/practice', observed: folderValue(page.doc) });
    } finally {
      await page.close();
    }

    // 2 · a browser tab: no native dialog, the path field only
    const tab = await renderPwa(VIEW, 'CopilotView', answer, {}, { url: 'http://device/app/copilot/' });
    try {
      checks.push({ name: 'a browser tab shows the path field and no «Choose…»', ok: tab.doc.querySelector('[data-elanous-copilot-choose-folder]') === null && folderValue(tab.doc) !== null, observed: textOf(tab.doc, 'form') });
    } finally {
      await tab.close();
    }

    // 3 · the daemon door (WSL side) reads a typed Windows path as the same folder
    __resetCopilotRunsForTest();
    const plain = realpathSync(mkdtempSync(join(ctx.universeRoot, 'plain-')));
    const started: CopilotStartInput[] = [];
    const deps = { authorize: () => true, stateRoot: join(ctx.universeRoot, 'state'), modes: () => ['auto'], newRunId: () => 'copilot-pick-1', start: async (input: CopilotStartInput) => { started.push(input); } };
    const post = (dir: string) => handleCopilot(new Request('http://d/v1/copilot/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: 'Write a README', dir }) }), deps);
    const unc = `\\\\wsl.localhost\\Ubuntu${plain.replace(/\//g, '\\')}`;
    const okRes = await post(unc);
    const missing = await post('C:\\Work\\nobody-practice');
    const missingBody = await missing.json() as { message?: string };
    checks.push({ name: 'a typed Windows path reaches the WSL daemon as the same folder (\\\\wsl.localhost\\… runs · C:\\… is /mnt/c/…)',
      ok: process.platform === 'win32' || (okRes.status === 202 && started[0]?.workdir === plain && missing.status === 404 && (missingBody.message ?? '').startsWith('/mnt/c/Work/nobody-practice ')),
      observed: { unc, status: okRes.status, workdir: started[0]?.workdir, missing: missing.status, message: missingBody.message } });
    __resetCopilotRunsForTest();

    for (const check of checks) ctx.recorder.event('desktop.copilot-folder-pick.check', check);
    const failed = checks.find((check) => !check.ok);
    if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
    return { ok: true };
  },
}];
