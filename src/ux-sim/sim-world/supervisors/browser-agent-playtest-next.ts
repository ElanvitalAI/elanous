import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileBugCard, parseBugCard, PlaytestRefusal, type BugCard, type PlaytestDriver } from '../../../browser-shared/browser-playtest.js';
import { playtestPolicy } from '../../../browser-shared/browser-playtest-policy.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { checklistDevVersion, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-BROWSER-AGENT-PLAYTEST-NEXT-PROOF', 'One reproduced playtest automatically registers one cell', 'happy'],
  ['BROWSER-PLAYTEST-NEXT-REDELIVERY', 'Concurrent redelivery preserves the existing cell and its disposition', 'repeat'],
  ['BROWSER-PLAYTEST-NEXT-NONBUG', 'Empty, capped and unreproducible runs never register bugs', 'nonbug'],
  ['BROWSER-PLAYTEST-NEXT-STORE-FAILURE', 'A failed board write is visible and retry registers exactly once', 'store'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title, mode]) => ({
  id, title,
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), previousSource = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, id);
    mkdirSync(root, { recursive: true });
    setElanousConfigDir(root);
    const checks: Record<string, boolean> = {};
    try {
      const policy = playtestPolicy();
      if (!policy) throw new Error('Missing playtest policy');
      const url = policy.origins[0]! + '/'; // World address comes from the live scope policy.
      let broken = true, capped = false, resets = 0;
      const driver: PlaytestDriver = {
        async reset() { resets += 1; },
        async step() { if (capped) throw new PlaytestRefusal('cap', 'Synthetic deadline reached'); },
        async view() { return { url, title: 'Cart', text: broken ? 'Cart: 2' : 'Cart: 1' }; },
      };
      const claim = { title: 'Adding one item adds two',
        steps: [{ kind: 'open' as const, url }, { kind: 'click' as const, selector: '#add-item' }],
        expect: { kind: 'text-includes' as const, value: 'Cart: 1' } };
      const run = () => fileBugCard(driver, claim, policy);
      const board = () => listChecklist(checklistDevVersion());
      if (mode === 'nonbug') {
        const empty = await fileBugCard(driver, { ...claim, steps: [] }, policy);
        checks.empty = 'refused' in empty && resets === 0;
        broken = false;
        const noBug = await run();
        capped = true;
        const cap = await run();
        checks.noInventedCell = 'status' in noBug && noBug.status === 'unreproducible'
          && 'status' in cap && cap.status === 'cap-reached' && board().items.length === 0;
        capped = false; broken = true;
      }
      if (mode === 'store') {
        // Inject a real filesystem failure, not a mocked board result.
        const obstruction = join(root, 'release');
        writeFileSync(obstruction, 'not a directory');
        let failed = false;
        try { await run(); } catch { failed = true; }
        checks.failureVisible = failed;
        rmSync(obstruction);
        checks.noPartialCell = board().items.length === 0;
      }
      const card = await run();
      const first = board().items[0];
      checks.oneCell = board().items.length === 1 && !!first && 'status' in card && card.status === 'open';
      checks.recipe = !!first?.body?.includes('Cart: 2') && first.body.includes('Cart: 1')
        && first.body.includes(url) && first.disposition === 'block' && first.status === 'yellow';
      const rawBody = first?.body ?? '';
      const jsonAt = rawBody.indexOf('{');
      let saved: BugCard | null = null;
      if (jsonAt >= 0) {
        try { saved = parseBugCard(JSON.parse(rawBody.slice(jsonAt))); } catch { saved = null; }
      }
      const [step0, step1] = saved?.steps ?? [];
      checks.steps = !!saved && saved.steps.length === 2
        && step0?.kind === 'open' && step0.url === url
        && step1?.kind === 'click' && step1.selector === '#add-item';
      if (mode === 'repeat' && first) {
        setItem(checklistDevVersion(), first.id, { disposition: 'known-issue', evidence: 'Reviewed by the owner' }, first.owner!);
        await Promise.all([run(), run()]);
        const after = board();
        checks.redelivery = after.items.length === 1 && after.items[0]?.disposition === 'known-issue'
          && after.items[0]?.evidence === 'Reviewed by the owner'
          && after.history.filter(event => event.field === 'add').length === 1;
      }
      ctx.recorder.event('browser.playtest.board-proof', { mode, checks });
      const expectedSteps = [{ kind: 'open', url }, { kind: 'click', selector: '#add-item' }];
      const diff = `expected 1 yellow/block board cell with steps=${JSON.stringify(expectedSteps)}; observed items=${board().items.length} steps=${JSON.stringify(saved?.steps ?? null)} checks=${JSON.stringify(checks)}`;
      return Object.values(checks).every(Boolean) ? { ok: true }
        : { ok: false, reason: 'playtest-board-registration', diff };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, previousSource);
    }
  },
}));
