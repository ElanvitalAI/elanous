import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileBugCard, parseBugCard, type PlaytestDriver } from '../../../browser-shared/browser-playtest.js';
import { playtestPolicy } from '../../../browser-shared/browser-playtest-policy.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { checklistDevVersion, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-AGENT-PLAYTEST-NEXT-ROWS',
  title: 'A reproduced browser bug creates one cell with replay steps even when found twice',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, 'playtest-next-rows');
    mkdirSync(root, { recursive: true });
    setElanousConfigDir(root);
    try {
      const policy = playtestPolicy();
      if (!policy?.origins[0]) return { ok: false, reason: 'missing-policy', diff: 'Expected a configured playtest origin' };
      const url = `${policy.origins[0]}/`;
      const events: string[] = [];
      const driver: PlaytestDriver = {
        async reset() { events.push('reset'); },
        async step(step) { events.push(step.kind); },
        async view() { return { url, title: 'Cart', text: 'Cart: 2' }; },
      };
      const claim = { title: 'One item adds two', steps: [{ kind: 'open' as const, url }, { kind: 'click' as const, selector: '#add-item' }], expect: { kind: 'text-includes' as const, value: 'Cart: 1' } };
      const first = await fileBugCard(driver, claim, policy);
      const firstBoard = listChecklist(checklistDevVersion());
      const item = firstBoard.items[0];
      const body = item?.body ?? '';
      let saved = null;
      try { saved = parseBugCard(JSON.parse(body.slice(body.indexOf('{')))); } catch { /* Invalid or missing recipe is a failed check. */ }
      const second = await fileBugCard(driver, claim, policy);
      const secondBoard = listChecklist(checklistDevVersion());
      const checks = {
        firstOpen: 'status' in first && first.status === 'open',
        oneAfterFirst: firstBoard.items.length === 1,
        savedSteps: saved?.steps.length === 2 && saved.steps[0]?.kind === 'open' && saved.steps[0].url === url && saved.steps[1]?.kind === 'click' && saved.steps[1].selector === '#add-item',
        savedExpectation: saved?.expect.kind === 'text-includes' && saved.expect.value === 'Cart: 1' && saved.actual.includes('Cart: 2'),
        secondSameBug: 'status' in first && 'status' in second && second.status === 'open' && first.id === second.id,
        oneAfterSecond: secondBoard.items.length === 1 && secondBoard.history.filter(event => event.field === 'add').length === 1,
        realReplay: JSON.stringify(events) === JSON.stringify(['reset', 'open', 'click', 'reset', 'open', 'click']),
      };
      ctx.recorder.event('browser.playtest.next-rows', { checks, firstCount: firstBoard.items.length, secondCount: secondBoard.items.length, events });
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'playtest-board-rows', diff: JSON.stringify(checks) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
  },
}];