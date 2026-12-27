import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// This is a partial-evidence ratchet, not a claim that the whole story works.
test('booking handoff runs in both engines and unmeasured story remains expected red', async () => {
  const { receipt } = await runSimKit({
    ref: 'desktop/LAUNCH-STORY-THREE-MINUTES',
    cell: 'SCENE-AUTHOR-55A260470EAF8BBA13F408DA',
    seeds: [1, 2], engine: 'both', isolate: 'inline',
  });
  expect(receipt.verdict).toBe('expected-red');
  expect(receipt.totals).toMatchObject({ runs: 2, pass: 0, xfail: 2, failures: 0 });
  for (const row of receipt.runs) {
    expect(row.firstDiff).toContain('Full launch story is not measured');
    const summary = JSON.parse(readFileSync(row.summaryPath, 'utf8')) as { scenarios: Array<{ dir: string }> };
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; data?: unknown });
    expect(events.filter(event => event.kind === 'launch-story.first-line').map(event => event.data)).toEqual([
      { status: 200, kind: 'chat', brainCalls: 0 },
    ]);
    expect(events.filter(event => event.kind === 'launch-story.chat-handoff').map(event => event.data)).toEqual([
      { bookingParts: 1, shownInChat: true, english: true },
    ]);
    expect(events.filter(event => event.kind === 'launch-story.chat-repeat').map(event => event.data)).toEqual([
      { sameWork: true, workCount: 1 },
    ]);
    expect(events.filter(event => event.kind === 'launch-story.partial-step').map(event => event.data)).toEqual([
      { name: 'first-screen', ok: true }, { name: 'drafts', ok: true }, { name: 'booking-handoff', ok: true },
      { name: 'approval', ok: true }, { name: 'publish', ok: true },
    ]);
  }
}, 120_000);
