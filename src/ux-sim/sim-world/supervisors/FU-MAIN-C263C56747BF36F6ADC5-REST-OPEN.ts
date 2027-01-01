import { join } from 'node:path';
import { createFrameMemoryConsumer } from '../../../capture/frame-memory.js';
import { openSurfaceEventsDb } from '../../../domains/surface-events.js';
import { recallSelfEvents, recordSelfEvent } from '../../../domains/self-awareness.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const id = 'FU-MAIN-C263C56747BF36F6ADC5-REST-OPEN';
const summary = 'tui:9: Edit(quokkafile.ts) · building QUOKKATOKEN feature';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A summarized frame is stored as a signal and stays out of self recall',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const db = openSurfaceEventsDb(join(ctx.universeRoot, 'surface-events.db'));
    try {
      const consumer = createFrameMemoryConsumer({
        record: (input) => { recordSelfEvent(db, input); },
        now: () => 1_000,
      });
      const recorded = consumer.observe({
        surfaceId: 'tui:9',
        instance: 'sim:frame-memory',
        frameAt: 500,
        text: '⏺ Edit(quokkafile.ts)\nbuilding QUOKKATOKEN feature',
      });
      const recalled = recallSelfEvents(db, 'QUOKKATOKEN');
      const signals = db.query('SELECT surface, kind, summary, refs FROM signals').all() as Array<{
        surface: string;
        kind: string;
        summary: string;
        refs: string;
      }>;
      const events = db.query('SELECT id FROM events').all();
      const eventFts = db.query('SELECT id FROM events_fts').all();
      const refs = signals[0]?.refs ? JSON.parse(signals[0].refs) as Record<string, unknown> : null;
      const ok = recorded !== null
        && recalled.length === 0
        && signals.length === 1
        && signals[0]?.summary === summary
        && signals[0]?.surface === 'ext:tui-observe'
        && signals[0]?.kind === 'frame'
        && JSON.stringify(refs) === JSON.stringify({
          surfaceId: 'tui:9',
          instance: 'sim:frame-memory',
          frameAt: 500,
        })
        && events.length === 0
        && eventFts.length === 0;
      ctx.recorder.event('frame-memory.integration', {
        recorded: recorded !== null,
        recalled: recalled.length,
        signals,
        events: events.length,
        eventFts: eventFts.length,
      });
      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'Frame signal storage or self-recall isolation differs',
            diff: JSON.stringify({ recorded, recalled, signals, events, eventFts }),
          };
    } finally {
      db.close();
    }
  },
}];
