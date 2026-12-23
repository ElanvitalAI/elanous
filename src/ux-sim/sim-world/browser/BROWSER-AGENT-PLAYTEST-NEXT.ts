import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { fileBugCard, recheckBugCard, type PlaytestDriver } from '../../../browser-shared/browser-playtest.js';
import { playtestPolicy } from '../../../browser-shared/browser-playtest-policy.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { checklistDevVersion, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/browser/BROWSER-AGENT-PLAYTEST-NEXT.yaml'), 'utf8')).fixtures as { title: string; expected: string; actual: string };

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'BROWSER-AGENT-PLAYTEST-NEXT',
  title: 'A repeated playtest bug registers one repair cell with its recipe',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, 'playtest-board');
    mkdirSync(root, { recursive: true });
    setElanousConfigDir(root);
    try {
      const policy = playtestPolicy();
      if (!policy || !policy.origins[0]) return { ok: false, reason: 'missing-playtest-policy', diff: 'Expected a playtest policy with an origin; none was available.' };
      const url = policy.origins[0] + '/';
      let fixed = false;
      const driver: PlaytestDriver = {
        async reset() {},
        async step() {},
        async view() { return { url, title: 'Cart', text: fixed ? fixture.expected : fixture.actual }; },
      };
      const claim = { title: fixture.title, steps: [{ kind: 'open' as const, url }], expect: { kind: 'text-includes' as const, value: fixture.expected } };
      const board = () => listChecklist(checklistDevVersion());
      const first = await fileBugCard(driver, claim, policy);
      const afterFirst = board();
      const second = await fileBugCard(driver, claim, policy);
      const afterSecond = board();
      if ('refused' in first || 'refused' in second) return { ok: false, reason: 'playtest-refused', diff: JSON.stringify({ first, second }) };
      fixed = true;
      const rechecked = await recheckBugCard(driver, first, policy);
      const item = afterSecond.items[0];
      const checks = {
        firstCardOpen: first.status === 'open',
        oneCellAfterFirst: afterFirst.items.length === 1,
        repeatedCardSameId: second.status === 'open' && second.id === first.id,
        oneCellAfterTwo: afterSecond.items.length === 1 && afterSecond.history.filter(event => event.field === 'add').length === 1,
        recipeSaved: !!item?.body?.includes(url) && item.body.includes(fixture.expected) && item.body.includes(fixture.actual),
        fixedOnReplay: !('refused' in rechecked) && rechecked.status === 'fixed',
        oneCellAfterFix: board().items.length === 1,
      };
      ctx.recorder.event('browser.playtest.next', { checks, firstCount: afterFirst.items.length, secondCount: afterSecond.items.length });
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'playtest-board-contract', diff: JSON.stringify(checks) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
  },
}];
