// LIVE-EYES-WATCHES-THE-HAND — the live talk consumes the hand's safe recorded facts.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startTalk } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const wait = (ms = 20) => new Promise<void>((done) => setTimeout(done, ms));
const until = async (what: string, check: () => boolean) => { const end = Date.now() + 5_000; while (!check()) { assert.ok(Date.now() < end, `expected ${what}`); await wait(); } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-WATCHES-THE-HAND', title: 'Live talk names the latest hand step and tells the person what to do',
  async run(ctx) {
    const root = join(ctx.universeRoot, `live-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const rig = world(root);
    const talk = await rig.press();
    await until('live session', () => talk.view().money !== null);
    rig.service({ type: 'session.started' });
    await until('session on', () => talk.view().phase === 'on');
    await until('run facts line', () => rig.liveReady());
    rig.live({ kind: 'workflow.run.node-done', detail: { runId: 'run-1', seq: 9, step: 'fill-nine-cells', status: 'done' } });
    await until('latest recorded step', () => talk.view().handFacts.latestStep === 'fill-nine-cells');
    assert.equal(talk.view().handFacts.latestStep, 'fill-nine-cells', 'C1 expected the run-written latest step');
    rig.service({ type: 'session.input_transcript.delta', delta: '어디까지 했어?' });
    rig.service({ type: 'session.delegation.created', delegation: { id: 'where', target: 'client' } });
    await until('latest step answer', () => rig.fromPage.some((event) => String(event.content).includes('fill-nine-cells')));
    assert.ok(rig.fromPage.some((event) => String(event.content) === 'The latest recorded hand step is fill-nine-cells.'), 'C1 expected one fact-based sentence');

    rig.live({ kind: 'workflow.run.node-done', detail: { runId: 'run-1', seq: 10, step: 'password-field', status: 'needs-human', needsPerson: 'Leave the password field and press Continue yourself' } });
    await until('human instruction', () => rig.fromPage.some((event) => String(event.content).includes('Leave the password field')));
    assert.equal(rig.fromPage.filter((event) => String(event.content).includes('Leave the password field')).length, 1, 'C2 expected one immediate sentence');
    assert.equal(rig.handStops(), 0, 'E1 expected facts never to initiate a hand stop');

    rig.live({ kind: 'workflow.run.completed', detail: { runId: 'run-1', seq: 11, status: 'done' } });
    await until('unknown completion answer', () => rig.fromPage.some((event) => String(event.content).includes('not known')));
    assert.ok(rig.fromPage.some((event) => String(event.content) === 'The latest run step is not known.'), 'E2 expected unknown rather than success');
    ctx.recorder.event('desktop.live-eyes-watches-the-hand', { seed: ctx.seed, checks: ['C1', 'C2', 'E1', 'E2'] });
    talk.end();
    return { ok: true };
  },
}];
