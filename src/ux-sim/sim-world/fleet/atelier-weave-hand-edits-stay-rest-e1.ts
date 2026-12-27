import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initial, templateDirector } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-model.js';
import { run } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-run.js';
import { chosen, shots } from '../../../kit/atelier-storyboard/shotlist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WEAVE-HAND-EDITS-STAY-REST-E1',
  title: 'Ask before replacing a hand edit that no longer fits a new take',
  async run(ctx) {
    const state = initial('en');
    Object.assign(state.brief, { goal: 'Launch', photo: 'photo.png' });
    state.board = await templateDirector(state.brief, new AbortController().signal);
    const shot = shots(state.board)[0]!;
    state.engines.rows = [{ ...shot.pick, rate: null }];
    shot.dur_s = 3;
    shot.action = 'Hand-edited action';
    const edited = {
      id: 'edited', file: 'edited.mp4', seconds: 4, provider: shot.pick.provider,
      source: shot.pick.source, cost_usd: null, verdict: 'keep' as const, note: 'hand edit',
    };
    shot.takes.push(edited);
    const answers: boolean[] = [];
    const promptLog: string[] = [];
    await run(
      state,
      new Blob(['fake product image']),
      async () => ({ file: 'too-short.mp4', seconds: 1 }),
      new AbortController().signal,
      () => {},
      async () => true,
      { id: shot.id, note: 'new take' },
      async (_shot, previous, candidate) => {
        promptLog.push(`${previous.file} -> ${candidate.file}`);
        answers.push(false);
        return false;
      },
    );

    const checks = [
      // C1: this is the independent literal check that the person was asked.
      { name: 'incompatible take asks the person', actual: promptLog, expected: ['edited.mp4 -> too-short.mp4'] },
      // C1: the answer to keep the edit leaves it selected instead of dropping it.
      { name: 'declining replacement keeps the edit selected', actual: [chosen(shot)?.file, shot.takes[0]?.verdict], expected: ['edited.mp4', 'keep'] },
      // E1 pinned: the already-delivered hand edit remains unchanged.
      { name: 'hand edit stays unchanged', actual: [shot.action, answers[0], shot.takes.length], expected: ['Hand-edited action', false, 2] },
    ];
    for (const check of checks) ctx.recorder.event('hand-edits.check', check);
    const failures = checks.filter((check) => JSON.stringify(check.actual) !== JSON.stringify(check.expected));
    const dir = join(ctx.universeRoot, 'hand-edits-rest-e1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(checks));
    return failures.length ? { ok: false, diff: JSON.stringify(failures) } : { ok: true };
  },
}];
