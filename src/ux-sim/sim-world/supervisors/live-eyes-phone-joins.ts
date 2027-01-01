// LIVE-EYES-PHONE-JOINS — partial evidence: ending the computer talk also asks the computer hand to stop.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-PHONE-JOINS',
  title: 'Ending the talk also stops the computer hand',
  async run(ctx) {
    const root = join(ctx.universeRoot, `phone-joins-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const computer = world(root);
    const talk = await computer.press();
    const deadline = Date.now() + 8000; // not-policy: test patience for a fake service
    while (talk.view().money === null) {
      assert.ok(Date.now() < deadline, 'expected computer talk to open; observed timeout');
      await new Promise((resolve) => setTimeout(resolve, 10)); // wait-reason: allow the fake connection to open
    }
    talk.end();
    talk.end();
    await new Promise((resolve) => setTimeout(resolve, 0)); // wait-reason: allow the hand request to finish
    assert.equal(computer.micStopped(), 1, `expected one computer microphone closed; observed ${computer.micStopped()}`);
    assert.equal(computer.handStops(), 1, `expected one computer hand stop; observed ${computer.handStops()}`);
    assert.equal(talk.view().phase, 'ended', `expected talk ended; observed ${talk.view().phase}`);
    const remote = world(join(root, 'remote'));
    const running = await remote.press();
    const remoteDeadline = Date.now() + 8000;
    while (running.view().money === null) {
      assert.ok(Date.now() < remoteDeadline, 'expected remote-stop computer talk to open');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const started = remote.replies.map((text) => JSON.parse(text)).find((reply) => reply.ok === true && typeof reply.id === 'string');
    assert.ok(started, 'expected a session ID from the real start door');
    const stop = (id: string) => remote.client.fetchJson('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'stop', id }) });
    await stop('another-session');
    assert.equal(remote.handStops(), 0, 'expected another session to leave the hand running');
    await Promise.all([stop(started.id), stop(started.id)]);
    await stop(started.id);
    assert.equal(remote.handStops(), 1, 'expected one hand stop for repeated remote ends');
    assert.ok(remote.toService.some((event) => event.type === 'session.close'), 'expected the service session to close');
    running.end();
    ctx.recorder.event('computer-talk-ended', { handStops: computer.handStops(), remoteHandStops: remote.handStops() });
    return { ok: true };
  },
}];
