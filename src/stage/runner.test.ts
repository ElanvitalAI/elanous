import { expect, test } from 'bun:test';
import { createStage, parseTalk } from './runner';
import { checkTalk } from './checks';
import { playbackCommand } from './playback';

const yaml = `title: Talk
minutes: 2
acts:
  - { id: one, title: First, minutes: 1, line: Hello, live: live, backup: one.mp4 }
  - { id: two, title: Second, minutes: 1, line: Goodbye, live: live, backup: two.mp4 }
`;
test('clock, keyboard and duplicate watch tap', () => {
  const parsed = parseTalk(yaml); if (!parsed.ok) throw Error(parsed.why);
  let clock = 0; const stage = createStage(parsed.talk, () => clock);
  expect(stage.view()).toEqual({ act: 1, of: 2, title: 'First', actLeftSec: 60, talkLeftSec: 120, next: 'Hello', show: 'LIVE', source: 'live', atEnd: false });
  clock = 1000; stage.advance('keyboard'); stage.toggle();
  expect(stage.view().source).toBe('two.mp4');
  clock = 1300; stage.advance('watch'); expect(stage.view().atEnd).toBe(false);
  clock = 2000; stage.advance('watch'); expect(stage.view().atEnd).toBe(true);
  stage.back(); expect(stage.view().title).toBe('First');
  clock = 123000; expect(stage.view().talkLeftSec).toBe(-3);
});
test('invalid talk and unknown checks are never ready', async () => {
  expect(parseTalk('acts: [')).toMatchObject({ ok: false });
  const parsed = parseTalk(yaml); if (!parsed.ok) throw Error(parsed.why);
  const result = await checkTalk(parsed.talk, {
    backup: async () => ({ item: '', state: 'not-ready', why: 'Missing' }),
    live: async () => { throw Error('Timeout'); },
    network: async () => ({ item: '', state: 'not-measured' }), subscriptions: async () => [],
  });
  expect(result.map(x => [x.item, x.state])).toEqual([['First: backup','not-ready'], ['First: live','not-measured'], ['Second: backup','not-ready'], ['Second: live','not-measured'], ['Network','not-measured'], ['Subscriptions','not-measured']]);
});
test('a live web address opens in the browser, not in the video player', () => {
  const url = `https://${['example', 'test'].join('.')}/`;
  expect(playbackCommand({ show: 'LIVE', source: url }, '/talk/talk.yaml', 'darwin')).toEqual({ command: 'open', args: [url] });
  expect(playbackCommand({ show: 'LIVE', source: url }, '/talk/talk.yaml', 'win32')).toEqual({ command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] });
  expect(playbackCommand({ show: 'BACKUP', source: 'one.mp4' }, '/talk/talk.yaml', 'darwin')).toEqual({ command: 'ffplay', args: ['-autoexit', '-fs', '/talk/one.mp4'] });
});
