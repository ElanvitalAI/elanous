import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as popout } from '../desktop/desktop-browser-popout.js';
import { simWorldScenarios as pick } from '../design/design-element-menu-component.js';
import { simWorldScenarios as secret } from '../desktop/browser-secret-inject.js';
import { simWorldScenarios as split } from '../supervisors/hot-file-split-desktop-browser-3be8fd.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cases = [
  ['ELANOUS-BROWSER-POPOUT', popout],
  ['DESIGN-ELEMENT-MENU-COMPONENT', pick],
  ['BROWSER-SECRET-INJECT', secret],
  ['HOT-FILE-SPLIT-DESKTOP-BROWSER-3BE8FD', split],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PANE-PREEXISTING-RED-4',
  title: 'Browser popout, design Pick, credential privacy and split policy hold together',
  async run(ctx) {
    for (const [id, scenes] of cases) {
      const scene = scenes.find(s => s.id === id);
      if (!scene) return simWorldFailure('Missing browser scene', id);
      const universeRoot = join(ctx.universeRoot, id);
      mkdirSync(universeRoot, { recursive: true });
      const events = new Map<string, Readonly<Record<string, unknown>>>();
      let exposed = 0;
      // Keep raw credential events out of the receipt even on failure. The source scene
      // separately checks results, logs and scripts on both the first fill and refill.
      const result = await scene.run({
        ...ctx, universeRoot, scenarioId: id,
        recorder: { ...ctx.recorder, event(kind, data = {}) {
          if (id === 'BROWSER-SECRET-INJECT') {
            const observed = JSON.stringify([kind, data]);
            exposed += ['sim-user', 'sim-password'].filter(value => observed.includes(value)).length;
          }
          events.set(kind === 'desktop.check' ? String(data.name) : kind, data);
        } },
      });
      if (!result.ok) return simWorldFailure(id, id === 'BROWSER-SECRET-INJECT' ? 'Credential check failed' : result.diff);
      const agent = events.get('agent keeps driving in the popped-out window')?.actual as Record<string, unknown> | undefined;
      const design = events.get('design.element-menu-artifacts');
      const policy = events.get('browser.policy.split');
      const denied = events.get('consent-denied');
      const ok = id === 'ELANOUS-BROWSER-POPOUT' ? agent?.inset === true && agent.agentPageInPopout === true
        : id === 'DESIGN-ELEMENT-MENU-COMPONENT' ? design?.components === 1 && design.screenshots === 1 && design.homeListed === 1
        : id === 'BROWSER-SECRET-INJECT' ? exposed === 0 && events.get('agent-output')?.credentialsExposed === false &&
          events.get('credential-fill')?.fillCount === 2 && events.get('credential-refill')?.fillDelta === 2 &&
          denied?.reads === 0 && denied.fills === 0
        : policy?.unchanged === true && policy.rejected === true;
      ctx.recorder.event('browser.regression', { id, ok, ...(id === 'BROWSER-SECRET-INJECT' ? { exposed } : {}) });
      if (!ok) return simWorldFailure(id, 'Missing or unexpected browser observations');
    }
    return { ok: true };
  },
}];
