import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { mountToolbarPage } from '../../../harness/browser-act.js';
import { simWorldScenarios as safety } from './RTCU-DEMO-SCENE-4-SIM-GREEN.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'RTCU-GUIDED-TOUR-RECIPE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Play the shipped guided tour and exercise the shared safety gates',
  async run(ctx) {
    const commands: string[] = [];
    let page: Awaited<ReturnType<typeof mountToolbarPage>> | undefined;
    try {
      // The local toolbar is the product entry point. Only the Electron navigation boundary is replaced.
      page = await mountToolbarPage(resolve(import.meta.dir, '../../../../apps/desktop/src/browser-toolbar.html'), command => {
        commands.push(command);
        if (command === 'elanous-browser://tour') page!.evaluate('window.__eln.set({guidedTourOpen:true,guidedTourHeight:50})');
        if (command === 'elanous-browser://tourclose') page!.evaluate('window.__eln.set({guidedTourOpen:false,guidedTourHeight:0})');
      });
      const { document } = page.window;
      const get = (name: string) => {
        const element = document.getElementById(name);
        assert(element, `missing ${name}`);
        return element as HTMLElement;
      };
      const statuses: string[] = [];
      get('guided-tour').addEventListener('elanous:tour', event => statuses.push((event as CustomEvent).detail.status));
      assert.equal(get('guided-tour').hidden, true);
      get('tour').click();
      assert.equal(get('guided-tour').hidden, false);
      for (const [index, target] of ['addr', 'world', 'pick'].entries()) {
        assert.equal(document.querySelector('.tour-target')?.id, target);
        assert.match(get('tour-message').textContent ?? '', new RegExp(`${index + 1}/3`));
        get('tour-next').click();
      }
      assert.deepEqual(statuses, ['playing', 'playing', 'playing', 'completed']);
      assert.equal(get('guided-tour').dataset.recipe, 'browser-basics');
      assert.equal(get('guided-tour').dataset.step, '3');
      assert.match(get('tour-message').textContent ?? '', /Tour complete/);
      assert.equal(document.querySelector('.tour-target'), null);
      get('tour').click();
      assert.equal(get('guided-tour').dataset.step, '0');
      get('tour-stop').click();
      assert.equal(get('guided-tour').hidden, true);
      assert.equal(get('guided-tour').dataset.status, 'cancelled');
      assert.deepEqual(commands, ['elanous-browser://tour', 'elanous-browser://tourclose']);
      ctx.recorder.event('guided-tour.completed', { statuses, targets: 3, replayed: true });
      const universeRoot = join(ctx.universeRoot, 'guided-tour-safety');
      mkdirSync(universeRoot, { recursive: true });
      const result = await safety[0]!.run({ ...ctx, universeRoot });
      if (result.ok) return result;
      const reason = result.reason ?? 'Guided tour safety contract failed';
      return simWorldFailure(reason, result.diff ?? reason);
    } catch (error) {
      return simWorldFailure('Guided tour or safety contract failed', String(error));
    } finally {
      page?.close();
    }
  },
}];
