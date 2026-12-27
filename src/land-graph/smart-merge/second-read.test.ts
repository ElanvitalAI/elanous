import { expect, test } from 'bun:test';
import { secondRead, type ReadAsk } from './second-read.js';

const ask: ReadAsk = { path: 'a.ts', solver: 'door', own: '@@ -5,1 +5,1 @@\n-old\n+strict\n', main: '@@ -5,1 +5,1 @@\n-old\n+other\n@@ -900,1 +900,1 @@\n-far\n+away\n', solved: '+strict' };
test('one clear word decides; the reason is handed on', async () => {
  expect(await secondRead(ask, [async () => 'KEPT'])).toBeNull();
  expect(await secondRead(ask, [async () => '**LOST: the old return stands in front of strict**'])).toContain('the old return stands in front');
  let seen = ''; await secondRead(ask, [async (_, user) => { seen = user; return 'KEPT'; }]);
  for (const part of [ask.own, '-old\n+other', ask.solved, ask.path]) expect(seen).toContain(part);
  expect(seen).not.toContain('away');
});
test('the instruction asks for a behavioural loss, not redundancy alone', async () => {
  let instruction = '';
  await secondRead(ask, [async system => { instruction = system; return 'KEPT'; }]);
  expect(instruction).toContain('input or state');
  expect(instruction).toContain('not by themselves losses');
  expect(instruction).toContain('commented-out copy is not running code');
  expect(instruction).toContain('branch or main; input or state; what happens now instead');
});
test('a reader that is silent or unclear is followed by the next; nobody left = not kept', async () => {
  const silent = async (): Promise<string> => { throw Error('503'); };
  expect(await secondRead(ask, [silent, async () => 'maybe', async () => 'KEPT'])).toBeNull();
  expect(await secondRead(ask, [silent])).toBe('needs a reader, the answer could not be read again (503)');
  expect(await secondRead({ ...ask, own: 'x'.repeat(200_000) }, [async () => 'KEPT'])).toContain('too long'); // not-policy: longer than a reader is given
});
test('notes clear repetition, but guarded and ambiguous answers remain refusals', async () => {
  let noted = '';
  expect(await secondRead({ ...ask, onNote: n => { noted = n; } }, [async () => 'LOST: the inner check is redundant'])).toBeNull();
  expect(noted).toBe('the inner check is redundant');
  expect(await secondRead({ ...ask, guarded: true }, [async () => 'LOST: the inner check is redundant'])).toBeTruthy();
  expect(await secondRead(ask, [async () => 'LOST: the check is redundant but a path may be affected'])).toBeTruthy();
  expect(await secondRead(ask, [async () => "LOST: main's undo no longer runs when the run is cut off; the file stays locked"])).toBeTruthy();
});
test('extracts free-form loss parts without inventing missing details', async () => {
  const run = async (reason: string, parts: unknown, guarded = false) => {
    let note = ''; let calls = 0;
    const result = await secondRead({ ...ask, guarded, onNote: n => { note = n; } }, [async () => ++calls === 1 ? `LOST: ${reason}` : JSON.stringify(parts)]);
    return { result, note, calls };
  };
  const incomplete = { side: null, input: null, instead: null, certainty: 'clear' };
  const remark = 'This fallback is never needed because the previous check already returns the same result';
  expect(await run(remark, incomplete)).toEqual({ result: null, note: remark, calls: 2 });
  const loss = "main's undo no longer runs when the run is cut off; the file stays locked";
  expect((await run(loss, { side: 'main', input: 'the run is cut off', instead: 'undo does not run; the file stays locked', certainty: 'clear' })).result).toBe(loss);
  expect((await run(remark, { ...incomplete, certainty: 'uncertain' })).result).toBe(remark);
  expect((await run(remark, {}, false)).result).toBe(remark);
  expect((await run(remark, incomplete, true)).result).toBe(remark);
});
