import { expect, test } from 'bun:test';
import { stopAnswer, type Began } from './chat-stop';

const pass = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); }); // wait-reason: short waits stand for the page's
function desk(send: (id: string) => Promise<unknown> = async () => ({})) {
  const seen: string[] = []; let name!: (began: Began) => void;
  const done = stopAnswer({ began: new Promise((resolve) => { name = resolve; }), send: (id) => { seen.push(`send ${id}`); return send(id); },
    endScreen: () => { if (!seen.includes('screen')) seen.push('screen'); }, endRequest: () => { seen.push('request'); }, tell: () => { seen.push('told'); } }, { screenMs: 20, tellMs: 60 }); // not-policy: short waits
  return { seen, name, done };
}

test('nothing is heard: the screen ends, then the person is told once; a stop that is possible later is still sent', async () => {
  const { seen, name, done } = desk();
  await pass(150);
  expect(seen).toEqual(['screen', 'told']);
  name({ id: 'a' }); await done;
  expect(seen).toEqual(['screen', 'told', 'send a', 'request']);
});
test('the service takes the stop: the screen and the request end together, and nothing is told', async () => {
  const { seen, name, done } = desk();
  name({ id: 'a' }); await done; await pass(100);
  expect(seen).toEqual(['send a', 'screen', 'request']);
});
test('a stop that hangs or fails is told once', async () => {
  const hangs = desk(() => new Promise(() => {}));
  hangs.name({ id: 'a' }); await pass(150);
  expect(hangs.seen).toEqual(['send a', 'screen', 'told']);
  const fails = desk(() => Promise.reject(new Error('fetch failed')));
  fails.name({ id: 'a' }); await fails.done; await pass(100);
  expect(fails.seen).toEqual(['send a', 'told', 'screen', 'request']);
});
test('a lost connection is told; an answer that had ended is not', async () => {
  const lost = desk(); lost.name('lost'); await lost.done;
  const ended = desk(); ended.name('ended'); await ended.done;
  const before = desk(() => Promise.reject(new Error('no-active-prompt'))); before.name({ id: 'a' }); await before.done;
  expect([lost.seen, ended.seen, before.seen]).toEqual([['told', 'screen', 'request'], ['screen', 'request'], ['send a', 'screen', 'request']]);
});
