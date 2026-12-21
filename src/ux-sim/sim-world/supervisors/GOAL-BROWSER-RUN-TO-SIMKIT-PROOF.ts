import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import { replayBrowserScene } from '../../simkit/browser-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RUN-TO-SIMKIT-PROOF',
  title: 'A completed browser run pins the observed site and screen fallback',
  async run(ctx) {
    const dom = (id: string) => ({ layer: 'dom', target: { 'data-el': id } });
    const recipe = (...steps: unknown[]) => JSON.stringify({
      name: 'upload', description: 'private-note', questions: { ready: { type: 'noul' } }, steps,
    });
    const calls: string[] = [];
    const runId = 'upload';
    const result = await browserBridgeAction({
      async agentAction(action, { selector }) {
        calls.push(action + selector);
        if (selector === '[data-el="choose"]') throw new BrowserActionError('not-found', 'Missing control');
        return { clicked: selector };
      },
    }, 'recipe', { runId, recipe: recipe(dom('attach'), dom('choose'), dom('send')) }, {
      ledgerRoot: ctx.universeRoot,
      hand: {
        allowedApps: ['Picker'],
        async capture() { return { app: 'Picker', width: 1, height: 1, pixels: new Uint8Array(4), regions: [] }; },
        async perform(target) { calls.push('screen:' + target); return 'done'; },
      },
    });
    const dir = join(ctx.universeRoot, runId);
    const files = readdirSync(dir).filter(file => file.endsWith('.simkit.json'));
    if (result.outcome !== 'done' || files.length !== 1 ||
        calls.join(',') !== 'click[data-el="attach"],click[data-el="choose"],screen:choose,click[data-el="send"]')
      return simWorldFailure(`Observed ${result.outcome}, ${files.length} scenes and ${calls.join(',')}`);
    const path = join(dir, files[0]!);
    if ((result.scene as { path?: string })?.path !== path || readFileSync(path, 'utf8').includes('private-note'))
      return simWorldFailure('Missing scene reference or private recipe metadata in scene');
    const original = await replayBrowserScene(path);
    if (!original.ok) return original;
    const changed = await replayBrowserScene(path, recipe(dom('attach'), dom('choose'), dom('cancel')));
    const bypass = await replayBrowserScene(path, recipe(dom('attach'), { layer: 'screen', target: 'choose' }, dom('send')));
    ctx.recorder.event('browser-replay', { original, changed, bypass });
    return !changed.ok && changed.diff.includes('matched 2 ') && !bypass.ok && bypass.diff.includes('matched 1 ')
      ? { ok: true } : simWorldFailure('A revised click or bypassed DOM fallback escaped detection');
  },
}];
