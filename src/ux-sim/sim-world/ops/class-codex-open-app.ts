import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopPracticeFor, registerCodeIpc } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { electronCodexOpener } from '../../../../apps/desktop/src/credit-redeem/codex-open-app.js';
import { openCodexMessage } from '../../../../apps/desktop/src/credit-redeem/codex-practice-view.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODEX-OPEN-APP',
  title: 'Practice opens installed Codex and offers installation only when missing',
  async run(ctx) {
    // Guard the production injection separately so removing it cannot leave the fake-host runs green.
    const main = readFileSync(new URL('../../../../apps/desktop/src/main.ts', import.meta.url), 'utf8');
    assert.match(main, /desktopPracticeFor\(\s*\{[^;]*?openCodex:\s*electronCodexOpener\(\s*\{\s*app,\s*shell\s*\}\s*\)/);

    for (const [platform, name] of [['win32', 'ChatGPT'], ['darwin', 'Codex']] as const) {
      for (const state of ['installed', 'missing', 'refused'] as const) {
        const home = join(ctx.universeRoot, platform, state);
        const calls: string[] = [];
        const openCodex = electronCodexOpener({
          app: { getApplicationNameForProtocol(url) {
            calls.push('lookup ' + url);
            return state === 'missing' ? '' : name;
          } },
          shell: { async openExternal(url) {
            calls.push('open ' + url);
            if (state === 'refused') throw new Error('Access denied');
          } },
        });
        const handlers = new Map<string, (event: { sender: { id: number } }) => unknown>();
        registerCodeIpc({
          ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
          owns: id => id === 7,
          optionsFor: () => { throw new Error('Opening Codex must not redeem a code'); },
          practice: desktopPracticeFor({ located: { missing: join(home, 'entry.cjs') }, codex: { home, platform }, openCodex }),
        });
        const invoke = handlers.get('elanous:practice:open-codex');
        assert.ok(invoke);
        const result = await invoke({ sender: { id: 7 } }) as { ok: boolean; detail?: string };
        ctx.recorder.event('practice.open-codex', { platform, state, calls, result });
        if (state === 'missing') {
          assert.deepEqual(calls, ['lookup codex://']);
          assert.deepEqual(result, { ok: false, detail: 'codex-not-installed' });
          assert.equal(openCodexMessage('en', result.detail), 'Codex is not installed — get the Codex app, then open it.');
        } else {
          assert.deepEqual(calls, ['lookup codex://', 'open codex://']);
          if (state === 'installed') assert.deepEqual(result, { ok: true });
          else {
            assert.deepEqual(result, { ok: false, detail: 'open-failed: Access denied' });
            assert.equal(openCodexMessage('en', result.detail), 'Could not open Codex from here — open the Codex app yourself.');
          }
        }
      }
    }
    return { ok: true };
  },
}];
