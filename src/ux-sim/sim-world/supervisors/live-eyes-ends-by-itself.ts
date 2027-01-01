import assert from 'node:assert/strict';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import type { SimWorldScenario } from '../types.js';

const policy = shippedPolicy as unknown as LiveEyesPolicy;

type FakeWorld = ReturnType<typeof makeWorld>;
function makeWorld(root: string) {
  let at = 0;
  let tick: (() => void) | undefined;
  const toService: Record<string, unknown>[] = [];
  const eyes = createLiveEyes({
    root,
    policy,
    now: () => at,
    keyOf: async () => 'scene-key',
    post: async () => Response.json({ session: { id: 'scene-session' }, transport: { sdp: 'v=0 answer' } }),
    attach: (_url, _key, events) => {
      events.open();
      return { send: (event: Record<string, unknown>) => toService.push(event), close: () => {} };
    },
    everySecond: (run) => { tick = run; return () => { tick = undefined; }; },
  });
  const call = async (body: Record<string, unknown>) => {
    const response = await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), eyes, async () => ({ stopped: true }));
    return JSON.parse(await response.text()) as Record<string, unknown>;
  };
  return {
    eyes,
    toService,
    call,
    run() { tick?.(); },
    set(seconds: number) { at = seconds * 1000; },
  };
}

const on = (answer: Record<string, unknown>): boolean => answer.on === true;
const ended = (answer: Record<string, unknown>, why: string): boolean => answer.on === false && answer.why === why;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-ENDS-BY-ITSELF',
  title: 'A live talk ends by itself when it is quiet or its page is gone',
  async run(ctx) {
    const quiet: FakeWorld = makeWorld(`${ctx.universeRoot}/quiet`);
    const started = await quiet.call({ do: 'start', sdp: 'v=0 offer', private: false });
    assert.equal(started.ok, true, 'C1 expected the live session to start');
    const id = String(started.id);
    for (let second = 0; second < policy.quiet_end_s - 1; second += 1) {
      quiet.set(second + 1);
      await quiet.call({ do: 'beat', id });
      quiet.run();
    }
    quiet.set(policy.quiet_end_s);
    quiet.run();
    const quietEnd = await quiet.call({ do: 'beat', id });
    assert.ok(ended(quietEnd, 'quiet'), 'C1 expected an explicit quiet end reason');
    assert.ok(quiet.toService.some((event) => event.type === 'session.close'), 'C1 expected the daemon to close the service session');
    ctx.recorder.event('LIVE-EYES-ENDS-BY-ITSELF.C1', { quietSeconds: policy.quiet_end_s, why: quietEnd.why });

    const gone: FakeWorld = makeWorld(`${ctx.universeRoot}/gone`);
    const goneStart = await gone.call({ do: 'start', sdp: 'v=0 offer', private: false });
    const goneId = String(goneStart.id);
    gone.set(policy.page_gone_s);
    gone.run();
    const goneEnd = await gone.call({ do: 'beat', id: goneId });
    assert.ok(ended(goneEnd, 'page-gone'), 'C2 expected page absence to end within the policy window');
    assert.ok(policy.page_gone_s <= 10, 'C2 expected the page window to be at most ten seconds');
    ctx.recorder.event('LIVE-EYES-ENDS-BY-ITSELF.C2', { pageGoneSeconds: policy.page_gone_s, why: goneEnd.why });

    const restart: FakeWorld = makeWorld(`${ctx.universeRoot}/restart`);
    const restartStart = await restart.call({ do: 'start', sdp: 'v=0 offer', private: false });
    const restartId = String(restartStart.id);
    restart.eyes.shutdown();
    restart.eyes.shutdown();
    assert.ok(ended(await restart.call({ do: 'beat', id: restartId }), 'daemon-stopped'), 'C3 expected shutdown to close the prior session');
    assert.equal(restart.toService.filter((event) => event.type === 'session.close').length, 1, 'C3 expected shutdown to close the service session exactly once');
    const afterRestart: FakeWorld = makeWorld(`${ctx.universeRoot}/restart`);
    assert.equal((await afterRestart.call({ do: 'beat', id: restartId })).why, 'daemon-stopped', 'C3 expected no session from before restart');
    ctx.recorder.event('LIVE-EYES-ENDS-BY-ITSELF.C3', { priorSession: 'closed', afterRestart: 'daemon-stopped' });

    const work: FakeWorld = makeWorld(`${ctx.universeRoot}/work`);
    const workStart = await work.call({ do: 'start', sdp: 'v=0 offer', private: false });
    const workId = String(workStart.id);
    await work.call({ do: 'working', id: workId });
    work.set(policy.quiet_end_s - 1);
    await work.call({ do: 'beat', id: workId });
    work.set(policy.quiet_end_s);
    work.run();
    assert.ok(ended(await work.call({ do: 'beat', id: workId }), 'quiet'), 'E1 expected agent work not to keep a silent talk open');
    ctx.recorder.event('LIVE-EYES-ENDS-BY-ITSELF.E1', { workingDoesNotRefreshSpeech: true });

    const reader: FakeWorld = makeWorld(`${ctx.universeRoot}/reader`);
    const readerStart = await reader.call({ do: 'start', sdp: 'v=0 offer', private: false });
    const readerId = String(readerStart.id);
    let prompts = 0;
    for (let second = 1; second <= policy.quiet_end_s - 10; second += 1) {
      reader.set(second);
      const answer = await reader.call({ do: 'beat', id: readerId });
      if (answer.ask === true) prompts += 1;
      reader.run();
    }
    assert.equal(prompts, 1, 'E2 expected one pre-end prompt for a mouse-only reader');
    assert.ok(on(await reader.call({ do: 'beat', id: readerId })), 'E2 expected the talk to remain on after the single prompt');
    ctx.recorder.event('LIVE-EYES-ENDS-BY-ITSELF.E2', { prompts });

    const page: FakeWorld = makeWorld(`${ctx.universeRoot}/page`);
    const pageStart = await page.call({ do: 'start', sdp: 'v=0 offer', private: false });
    page.set(policy.page_gone_s);
    page.run();
    const pageEnd = await page.call({ do: 'beat', id: String(pageStart.id) });
    assert.ok(ended(pageEnd, 'page-gone'), 'U1 expected the daemon alone to close a disappeared page');
    assert.ok(page.toService.some((event) => event.type === 'session.close'), 'U1 expected no presence after the page disappeared');
    ctx.recorder.event('LIVE-EYES-ENDS-BY-ITSELF.U1', { daemonOnly: true, closed: true });
    return { ok: true };
  },
}];
