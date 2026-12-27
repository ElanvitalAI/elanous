// LAND-REPAIR-55944-SEEN — Korean screen: unmapped tools (including Codex approval requests) show their original name and
// allow «이번만 허용», and a disabled «나누기» button on the side-panel strip shows its reason in Korean.
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { approvalTitle } from '../../../../apps/pwa/src/components/chat/approval-title.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-55944-SEEN',
  title: 'Korean approval allows unmapped tools with original name and disabled Split shows reason',
  async run(ctx) {
    // 1. Side-panel strip: disabled «나누기» in Korean must show a non-empty Korean reason.
    const stripPath = join(ctx.universeRoot, 'right-panel-strip.html');
    copyFileSync(join(import.meta.dir, '../../../../apps/desktop/src/right-panel-strip.html'), stripPath);
    const dom = new JSDOM(readFileSync(stripPath, 'utf8'), { runScripts: 'outside-only' });
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'ko-KR' });
    dom.window.eval(dom.window.document.querySelector('script')!.textContent!);
    const panel = (dom.window as unknown as { __elnPanel: { set(s: object): void } }).__elnPanel;
    panel.set({ browser: true, files: false, work: false, mode: 'browser', active: 'browser', splitEnabled: false, splitReason: 'Open the files too (⌘⇧E) to split the panel' });
    const doc = dom.window.document;
    const layout = doc.getElementById('layout') as HTMLButtonElement | null;
    const disabled = layout?.disabled === true;
    const layoutTitle = layout?.title ?? '';
    ctx.recorder.event('strip-disabled-split', { disabled, layoutTitle });
    dom.window.close();
    if (!disabled || !layoutTitle || !/[가-힣]/u.test(layoutTitle)) {
      return simWorldFailure('Disabled Split button missing Korean reason', `disabled=${disabled} title=${JSON.stringify(layoutTitle)}`);
    }

    // 2. Unmapped tool titles (including Codex-style requests) in Korean keep original name and are not blocked.
    for (const tool of ['WRITEX', 'DELEG', 'WTERM', 'Run pwd']) {
      const got = approvalTitle(tool, true, (s) => s);
      if (got.unknown || got.label !== tool) {
        return simWorldFailure('Unmapped tool blocked or renamed in Korean', `tool=${tool} got=${JSON.stringify(got)}`);
      }
    }

    // 3. Real ToolApprovalSheet React component test in Korean for unmapped/Codex tools.
    const test = spawnSync(
      'bun',
      ['test', join(import.meta.dir, '../../../../apps/pwa/src/components/tool-approval/use-tool-approval.test.ts'), '-t', 'approval names follow screen language'],
      { encoding: 'utf8', timeout: 30_000, env: { ...process.env, TMPDIR: ctx.universeRoot } },
    );
    ctx.recorder.event('approval-sheet-test', { status: test.status });
    if (test.status !== 0 || !test.stderr.includes('1 pass')) {
      return simWorldFailure('ToolApprovalSheet Korean unmapped tool check failed', `${test.error ?? ''} ${test.stderr}`);
    }
    return { ok: true };
  },
}];
