// Drives the shipped talk and daemon door against the existing fake live service and devices.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const until = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 8000; // not-policy: test patience
  while (!check()) { assert.ok(Date.now() < deadline, 'expected the live talk to advance before timeout'); await new Promise((resolve) => setTimeout(resolve, 10)); } // wait-reason: asynchronous fake service
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-KEEPS-THE-FACTS', title: 'A live talk keeps its earlier displayed work',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'live-facts'); mkdirSync(root, { recursive: true });
    let pageTime = Date.now();
    const fake = world(root, { autoDisplay: false, pageNow: () => pageTime }); const talk = await fake.press();
    await until(() => fake.posted.length > 0); fake.service({ type: 'session.started' });
    fake.service({ type: 'session.input_transcript.delta', delta: 'Read the price' });
    fake.service({ type: 'session.delegation.created', delegation: { id: 'one' } });
    await until(() => talk.view().job?.state === 'heard'); talk.startJob();
    await until(() => fake.asked.length === 1); fake.finish('Price: 129 dollars');
    await until(() => talk.view().result === 'Price: 129 dollars');
    fake.service({ type: 'session.output_transcript.delta', delta: 'Perhaps it is 900 dollars' });
    assert.equal(talk.view().facts?.length ?? 0, 0, 'expected no saved fact before the person confirms the answer');
    talk.confirmResult?.();
    assert.deepEqual(talk.view().facts, [{ task: 'Read the price', answer: 'Price: 129 dollars' }], 'expected the confirmed displayed answer and task, not the model guess');
    talk.confirmResult?.();
    assert.equal(talk.view().facts?.length, 1, 'expected confirming twice to leave one fact');
    const before = fake.fromPage.length;
    fake.service({ type: 'session.input_transcript.delta', delta: 'What was the price?' });
    const notes = fake.fromPage.slice(before).map((event) => String(event.content ?? '')).join('\n');
    assert.ok(notes.includes('Price: 129 dollars'), `expected confirmed price in the note to the service; observed ${notes}`);
    assert.ok(!notes.includes('900 dollars'), `expected the guess to be excluded; observed ${notes}`);
    pageTime += 1500; // not-policy: advance the fake page clock past the sentence boundary
    const again = fake.fromPage.length;
    fake.service({ type: 'session.input_transcript.delta', delta: 'What was the price?' });
    const repeated = fake.fromPage.slice(again).map((event) => String(event.content ?? '')).join('\n');
    assert.ok(repeated.includes('Price: 129 dollars'), `expected the confirmed price for a repeated question; observed ${repeated}`);
    assert.ok(!repeated.includes('900 dollars'), `expected the guess to remain excluded; observed ${repeated}`);
    // Eleven completed jobs exercise the real talk door, with no paid service.
    for (let i = 0; i < 11; i++) {
      const task = `Job ${i}`, answer = `Value ${i}`;
      fake.service({ type: 'session.output_transcript.delta', delta: 'Ready' });
      fake.service({ type: 'session.input_transcript.delta', delta: task });
      fake.service({ type: 'session.delegation.created', delegation: { id: `job-${i}` } });
      await until(() => talk.view().job?.state === 'heard');
      talk.startJob(task); await until(() => fake.asked.length === i + 2); fake.finish(answer);
      await until(() => talk.view().result === answer); talk.confirmResult?.();
    }
    assert.equal(talk.view().facts?.length, 10, `expected 10 facts after 12 jobs; observed ${talk.view().facts?.length}`);
    assert.equal(talk.view().facts?.[0]?.task, 'Job 1', `expected oldest remaining job to be Job 1; observed ${talk.view().facts?.[0]?.task}`);
    fake.service({ type: 'session.output_transcript.delta', delta: 'Ready' });
    fake.service({ type: 'session.input_transcript.delta', delta: 'Job 10' });
    fake.service({ type: 'session.delegation.created', delegation: { id: 'correct' } });
    await until(() => talk.view().job?.state === 'heard'); talk.startJob('Job 10');
    await until(() => fake.asked.length === 13); fake.finish('Value 77');
    await until(() => talk.view().result === 'Value 77'); talk.confirmResult?.();
    assert.deepEqual(talk.view().facts?.filter((fact) => fact.task === 'Job 10'), [{ task: 'Job 10', answer: 'Value 77' }], 'expected the correction once with the last value');
    talk.end(); ctx.recorder.event('desktop.live-eyes-facts-partial', { seed: ctx.seed });
    return { ok: true };
  },
}];