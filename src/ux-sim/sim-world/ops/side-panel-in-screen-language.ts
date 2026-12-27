// The shipped strip and approval card run on a fake Korean device; 360px layout remains open.
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIDE-PANEL-IN-SCREEN-LANGUAGE',
  title: 'Side panel follows the screen language',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'right-panel-strip.html');
    copyFileSync(join(import.meta.dir, '../../../../apps/desktop/src/right-panel-strip.html'), path);
    const dom = new JSDOM(readFileSync(path, 'utf8'), { runScripts: 'outside-only' });
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'ko-KR' });
    dom.window.eval(dom.window.document.querySelector('script')!.textContent!);
    const panel = (dom.window as unknown as { __elnPanel: { set(s: object): void } }).__elnPanel;
    panel.set({ browser: true, files: true, work: true, mode: 'tabs', active: 'work', splitEnabled: true });
    const doc = dom.window.document;
    const actual = [doc.getElementById('go-browser')?.childNodes[0]?.textContent, ...['go-files', 'work-text', 'layout'].map(id => doc.getElementById(id)?.textContent)];
    const expected = ['브라우저', '파일', '작업', '나누기'];
    ctx.recorder.event('strip-words', { actual });
    dom.window.close();
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('Korean strip words differ', `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    const test = spawnSync('bun', ['test', join(import.meta.dir, '../../../../apps/pwa/src/components/tool-approval/use-tool-approval.test.ts'), '-t', 'approval names follow screen language without exposing internal names'], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    ctx.recorder.event('approval-words', { status: test.status });
    if (test.status !== 0 || !test.stderr.includes('1 pass')) return simWorldFailure('Approval card check failed', `${test.error ?? ''} ${test.stderr}`);
    return { ok: true };
  },
}];
