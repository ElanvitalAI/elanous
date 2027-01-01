import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import { handleLiveEyes } from '../../../nexus/api/live-eyes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as moneyScenes } from './LIVE-EYES-MONEY-LINE.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63107-PROOF', title: 'Daily limits and guest protection work together',
  async run(ctx) {
    const money = await moneyScenes[0]!.run(ctx);
    if (!money.ok) return money;
    const root = join(ctx.universeRoot, 'guest-case');
    const guestFile = join(root, 'device-door', 'can-do.json');
    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(guestFile, '{"guests":false}', { mode: 0o600 });
    let now = 0, tick = () => {}, closes = 0;
    const policy: LiveEyesPolicy = { model: 'test', voice: { ko: 'test', other: 'test' }, sessions_url: 'https://example.invalid', watch_url: 'wss://example.invalid/{id}', keys: ['TEST'], usd_per_minute: { voice: 0.05, seeing: 0.02, standby: 0.02 }, day_limit_usd: 2, frame_every_ms: 1000, quiet_end_s: 100, page_gone_s: 10, watch_must_open_s: 8, note_every_s: 100 };
    const eyes = createLiveEyes({ root, policy, now: () => now, keyOf: async () => 'fake', post: async () => Response.json({ session: { id: 'fake' }, transport: { sdp: 'v=0 answer' } }), attach: (_url, _key, events) => { queueMicrotask(() => events.open()); return { send: () => { closes++; }, close() {} }; }, everySecond: run => { tick = run; return () => {}; } });
    const call = async (body: object) => (await handleLiveEyes(new Request('http://localhost/v1/live-eyes', { method: 'POST', body: JSON.stringify(body) }), eyes)).json() as Promise<Record<string, any>>;
    const limit = await call({ do: 'set-limit', limit: 0.10 });
    const started = await call({ do: 'start', sdp: 'v=0 offer' });
    writeFileSync(guestFile, '{broken');
    tick(); tick();
    const ended = await call({ do: 'beat', id: started.id });
    if (limit.limit !== 0.10 || !started.ok || started.limit !== 0.10 || ended.why !== 'guest-unknown' || closes !== 1) return simWorldFailure(`guest and limit: ${JSON.stringify({ limit, started, ended, closes })}`);
    writeFileSync(guestFile, '{"guests":false}', { mode: 0o600 });
    const second = await call({ do: 'start', sdp: 'v=0 offer' });
    now = 10_000;
    tick();
    const deadline = await call({ do: 'beat', id: second.id });
    if (!second.ok || deadline.why !== 'page-gone') return simWorldFailure(`page deadline: ${JSON.stringify({ second, deadline })}`);
    return { ok: true };
  },
}];
