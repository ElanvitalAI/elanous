// ELAN-ASK-RUN-8F6549AC-BF00-4FAC-B910-D39C512CBA16-1 — exercise the daemon's live talk meter.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from '../../../live-eyes/session.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-MONEY-METER',
  title: 'Counts reported seconds and clock fallback without zeroing cost',
  async run(ctx) {
    const policy: LiveEyesPolicy = {
      model: 'gpt-live-1.2', voice: { ko: 'noeul', other: 'marin' },
      sessions_url: 'https://example.invalid', watch_url: 'wss://example.invalid/{id}', keys: ['TEST'],
      usd_per_minute: { voice: 0.05, seeing: 0.02, standby: 0.02 }, day_limit_usd: 2,
      frame_every_ms: 1000, quiet_end_s: 90, page_gone_s: 10, watch_must_open_s: 8, note_every_s: 15,
    };
    let now = 1_700_000_000_000;
    let events: WatchEvents | undefined;
    const live = createLiveEyes({ root: join(ctx.universeRoot, 'live-meter'), policy, now: () => now,
      keyOf: async () => 'test', post: async () => Response.json({ session: { id: 'test' }, transport: { sdp: 'answer' } }),
      attach: (_url, _key, callbacks) => { events = callbacks; return { send() {}, close() {} }; },
      everySecond: () => () => {},
    });
    try {
      const start = await live.start('offer', false);
      if (!start.ok) throw new Error(`start refused: ${start.why}`);
      assert.ok(events);
      now += 10_000;
      assert.ok(Math.abs((live.beat(start.id).usd ?? 0) - 0.011666666666666667) < 1e-12);
      events.event({ type: 'session.usage.updated', usage: { seconds: 60 } });
      assert.ok(Math.abs((live.beat(start.id).usd ?? 0) - 0.05) < 1e-12);
      now += 10_000;
      assert.ok(Math.abs((live.beat(start.id).usd ?? 0) - 0.06166666666666667) < 1e-12);
      ctx.recorder.event('live-meter', { clock: 'counted', reported: 'counted' });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { live.shutdown(); }
  },
}];
