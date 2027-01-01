import { expect, test } from 'bun:test';
import { JobLine } from './job-line.js';

const job = (id: string, ...computers: string[]) => ({ id, sessionId: id, computers });

test('independent computers overlap; conflicting jobs wait in order', async () => {
  const line = new JobLine(2);
  const first = await line.acquire(job('first', 'windows'));
  const mac = await line.acquire(job('mac', 'mac'));
  expect(first).not.toBeNull(); expect(mac).not.toBeNull();
  const progress: string[] = [];
  let started = false;
  const waiting = line.acquire(job('second', 'windows'), (place, before) => progress.push(`${place}:${before}`)).then(release => { started = true; return release; });
  await Promise.resolve();
  expect(started).toBe(false);
  expect(progress).toEqual(['1:first']);
  first!();
  const second = await waiting;
  expect(second).not.toBeNull(); expect(started).toBe(true);
  second!(); mac!();
});

test('cancel frees the line and capacity refuses excess waiting work', async () => {
  const line = new JobLine(1);
  const front = await line.acquire(job('front', 'windows'));
  const waiting = line.acquire(job('waiting', 'windows'));
  expect(await line.acquire(job('excess', 'windows'))).toBeNull();
  line.cancelSession('waiting');
  expect(await waiting).toBeNull();
  const next = line.acquire(job('next', 'windows'));
  front!();
  (await next)!();
});

test('a broken progress listener cannot wedge the computer', async () => {
  const line = new JobLine(2);
  const first = await line.acquire(job('first', 'windows'));
  const second = line.acquire(job('second', 'windows'), () => { throw new Error('disconnected'); });
  const third = line.acquire(job('third', 'windows'));
  first!();
  const releaseSecond = await second;
  expect(releaseSecond).not.toBeNull();
  releaseSecond!();
  const releaseThird = await third;
  expect(releaseThird).not.toBeNull();
  releaseThird!();
});

test('a two-computer job does not overtake a conflicting waiter', async () => {
  const line = new JobLine(3);
  const front = await line.acquire(job('front', 'windows'));
  const both = line.acquire(job('both', 'windows', 'mac'));
  let started = false;
  const mac = line.acquire(job('mac', 'mac')).then(release => { started = true; return release; });
  await Promise.resolve(); expect(started).toBe(false);
  front!(); const releaseBoth = await both;
  await Promise.resolve(); expect(started).toBe(false);
  releaseBoth!(); (await mac)!();
});
