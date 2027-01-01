import { expect, test } from 'bun:test';
import { firstThatWorks } from './voice-that-works.js';

test('a service with a dead key hands over, and the one that answered is asked first from then on', async () => {
  const asked: string[] = [];
  const service = (id: string, works: boolean) => async () => ({
    id,
    say: async () => { asked.push(id); if (!works) throw new Error('401'); return id; },
  });
  const ask = firstThatWorks('stt', [service('dead', false), async () => null, service('good', true)]);
  expect(await ask((one) => one.say())).toEqual({ answer: 'good', id: 'good' });
  expect(await ask((one) => one.say())).toEqual({ answer: 'good', id: 'good' });
  expect(asked).toEqual(['dead', 'good', 'good']);
});

test('no service at all is null, all of them failing is the last error', async () => {
  expect(await firstThatWorks('tts', [async () => null])(async () => 1)).toBeNull();
  await expect(firstThatWorks('tts', [async () => ({ id: 'a' })])(async () => { throw new Error('402'); })).rejects.toThrow('402');
});
