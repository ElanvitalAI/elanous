import assert from 'node:assert/strict';
import { outputCardFromToolOutput } from '../../../../apps/pwa/src/lib/output-card.js';
import { timelineFromCard, type TimelineObservations } from '../../../rtcu/multi-os/timeline.js';
import type { SimWorldScenario } from '../types.js';

/** Synthetic tool event enters through the same parser used by the chat card. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-ONE-TIMELINE', title: 'One host-clock timeline across two computers',
  async run(ctx) {
    const base = 1_700_000_000_000;
    // A guest timestamp is deliberately ten minutes behind. Only the separately
    // recorded Mac observations below are passed to the card event.
    const guestClock = base - 600_000;
    assert.equal(base - guestClock, 600_000, `Expected guest clock ten minutes behind; observed ${base - guestClock}ms`);
    const observations: TimelineObservations = {
      steps: [
        { computer: 'windows', description: 'Prepared the table', result: 'done', startedAt: base, endedAt: base + 20_000 },
        { computer: 'windows', description: 'Checked the table', result: 'done', startedAt: base + 20_000, endedAt: base + 50_000 },
        { computer: 'windows', description: 'Saved the file', result: 'done', startedAt: base + 50_000, endedAt: base + 60_000 },
        { computer: 'windows', description: 'Tidied up', result: 'done', startedAt: base + 60_000, endedAt: base + 100_000 },
        { computer: 'mac', description: 'Prepared the page', result: 'done', startedAt: base + 10_000, endedAt: base + 30_000 },
        { computer: 'mac', description: 'Waited for the file', result: 'done', startedAt: base + 30_000, endedAt: base + 70_000 },
        { computer: 'mac', description: 'Wrote the page', result: 'done', startedAt: base + 70_000, endedAt: base + 90_000 },
      ],
      transfers: [{ from: 'windows', to: 'mac', name: 'table.csv', bytes: 1024, at: base + 65_000 }],
      waits: [{ reason: 'Waiting for the file', startedAt: base + 30_000, endedAt: base + 70_000 }],
    };
    const event = (timeline: TimelineObservations) => ({ kind: 'rtcu.output-card@1', ref: { graph: 'sim', run: 'one', node: 'job' },
      status: 'done', title: 'Two computers', result: 'Finished', buttons: [], irreversible: [],
      evidence: { mode: 'synthetic', frameHashes: [], steps: 7, stopReason: '', startedAt: null, endedAt: null },
      replay: { label: 'View process', href: '/replay' }, focus: { before: '', after: '', changed: false }, timeline });
    const card = outputCardFromToolOutput({ content: [{ text: JSON.stringify(event(observations)) }] });
    assert(card, `Expected shipped card parser to accept the event; observed ${JSON.stringify(card)}`);
    const timeline = timelineFromCard(card);
    assert(timeline, `Expected two-computer timeline; observed ${JSON.stringify(timeline)}`);
    assert.deepEqual(timeline.lines.map(x => x.at! - base), [0, 10_000, 20_000, 30_000, 50_000, 60_000, 65_000, 70_000], `Expected host-clock order; observed ${JSON.stringify(timeline.lines)}`);
    const names = timeline.lines.map(x => x.text);
    assert(names[4]!.includes('Saved the file') && names[6]!.includes('Windows → This Mac: table.csv (1024 bytes)') && names[7]!.includes('Wrote the page'), `Expected file between producer and consumer; observed ${JSON.stringify(names)}`);
    assert.equal(timeline.totalMs, 100_000, `Expected total 100000ms; observed ${timeline.totalMs}`);
    assert.equal(timeline.overlapMs, 80_000, `Expected overlap 80000ms; observed ${timeline.overlapMs}`);
    assert.deepEqual(timeline.longestWait, { reason: 'Waiting for the file', durationMs: 40_000 }, `Expected 40000ms file wait; observed ${JSON.stringify(timeline.longestWait)}`);
    const stopped = { ...observations, steps: observations.steps.map((s, i) => i === 6 ? { ...s, endedAt: null, result: 'stopped' } : s) };
    const stoppedTimeline = timelineFromCard(outputCardFromToolOutput(event(stopped)));
    assert(stoppedTimeline && stoppedTimeline.lines.some(x => x.text.includes('stopped')) && stoppedTimeline.totalMs === null && stoppedTimeline.overlapMs === null, `Expected stopped step and unmeasured durations; observed ${JSON.stringify(stoppedTimeline)}`);
    const single = { ...observations, steps: observations.steps.filter(s => s.computer === 'mac'), transfers: [] };
    assert.equal(timelineFromCard(outputCardFromToolOutput(event(single))), null, 'Expected one-computer card unchanged; observed a timeline');
    ctx.recorder.event('desktop.one-timeline', { seed: ctx.seed, lines: timeline.lines.length });
    return { ok: true };
  },
}];
