import { join } from 'node:path';
import { liveSessionActor } from '../../../../apps/desktop/src/browser-pane-actor.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { lastToolbarState, mountToolbar, rig } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

// Real BrowserPane actions → toolbar DOM → toolbar navigation → the same space state machine.
// Process lifecycle edges are n/a: this slice creates no child processes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-TAB-GROUP-AGENT-SPACE-UI-PROOF',
  title: 'Two agent spaces appear as tab groups and the person takes over only the selected space',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    const r = rig(join(ctx.universeRoot, 'home'));
    let toolbar: Awaited<ReturnType<typeof mountToolbar>> | undefined;
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-tab-group.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    };
    try {
      r.pane.show(false);
      await r.pane.agentAction('open', { spaceMember: 'research', url: 'https://research.example/' });
      await r.pane.agentAction('open', { spaceMember: 'review', url: 'https://review.example/' });
      toolbar = await mountToolbar(r);
      const doc = toolbar.window.document;
      const groups = () => Array.from(doc.querySelectorAll('#spaces [role="group"]')).filter((el) => el.getAttribute('data-space') !== 'human');
      check('two named groups for two spaces', groups().map((el) => el.getAttribute('aria-label')), ['research tab group', 'review tab group']);
      check('each group contains its page tab', groups().map((el) => el.querySelectorAll('[role="tab"]').length), [1, 1]);
      check('page titles are visible', groups().map((el) => el.querySelector('button span')?.textContent), ['Page', 'Page']);
      const click = (selector: string) => {
        const el = doc.querySelector<HTMLElement>(selector);
        if (!el) { failures.push(`missing ${selector}`); return; }
        el.click();
      };
      click('[data-space="member:research"] button');
      check('select research', lastToolbarState(r, 'space'), 'member:research');
      click('#takeover');
      check('selected space is handed off', r.pane['spaces'].get('member:research').mode, 'handed-off');
      check('other space keeps driving', r.pane['spaces'].get('member:review').mode, 'agent');
      check('handoff is visible', groups()[0]?.textContent?.includes('Your turn'), true);
      click('#done');
      await r.pane.agentAction('takeover', { spaceMember: 'research' });
      click('[data-space="member:review"] button');
      check('select review', lastToolbarState(r, 'space'), 'member:review');
      check('research resumes', r.pane['spaces'].get('member:research').mode, 'agent');
    } finally {
      toolbar?.close();
      r.pane.hide();
      for (const id of ['member:research', 'member:review'] as const) liveSessionActor(r.pane, id)?.end();
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
