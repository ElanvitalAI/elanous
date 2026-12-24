// Exercise scheduled storyboard notifications and the on-disk episode ledger together.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initial, templateDirector } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-model.js';
import { scheduledStoryboard } from '../../../../apps/desktop/src/atelier-storyboard/scheduled-storyboard.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MOTION-RUNS-BY-SCHEDULE-REST-C2',
  title: 'Scheduled run keeps and displays its money limit',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'scheduled-film');
    mkdirSync(folder, { recursive: true });
    const state = initial('en');
    Object.assign(state.brief, { goal: 'Product film', photo: 'photo.png' });
    const board = await templateDirector(state.brief, new AbortController().signal);
    const messages: string[] = [];
    let calls = 0;
    const run = (limit: number) => scheduledStoryboard({
      board, folder, photo: join(folder, 'photo.png'), image: new Blob(['photo']), limit,
      dailyAvailable: () => false,
      runner: async () => { calls++; return { reason: 'failed' as const }; },
      signal: new AbortController().signal,
      notify: async text => { messages.push(text); },
      render: async () => ({ outcome: 'ok' as const, master: 'draft.mp4', subtitles: 'subtitles.srt' }),
    });
    await run(2);
    assert.equal(JSON.parse(readFileSync(join(folder, 'episode-budget.json'), 'utf8')).limit_usd, 2);
    assert.match(messages[0]!, /\$0\.00 of \$2\.00/);
    assert.match(messages[1]!, /\$0\.00 of \$2\.00/);
    messages.length = 0;
    await run(5); // Updating the configured proposal must not reset this run's saved approval.
    assert.equal(JSON.parse(readFileSync(join(folder, 'episode-budget.json'), 'utf8')).limit_usd, 2);
    assert.match(messages[0]!, /\$0\.00 of \$2\.00/);
    assert.match(messages[1]!, /\$0\.00 of \$2\.00/);
    assert.equal(calls, 0, 'daily denial still prevents paid calls');
    ctx.recorder.event('saved-and-displayed-limit', { limit: 2, paidCalls: calls });
    return { ok: true };
  },
}];
