import { expect, test } from 'bun:test';
import { hostname } from 'node:os';
import { lineText, teamRunLines, type TeamLine } from './events.js';
import { saysStopTeam } from './policy.js';
import { openTeamRun, stopSentence, stopTeamsOf } from './run.js';

const member = (name: string, deaf = false) => { let on = true, asked = 0; return { id: name, name, running: () => on, stop() { asked += 1; if (!deaf) on = false; }, asked: () => asked }; };

test('one stop for one run: the second call hears the same answer, and nobody is asked twice', async () => {
  const run = openTeamRun({ id: 'a', chat: 'chat' }, { waitMs: 20, lookEveryMs: 2 }), one = member('one'), two = member('two', true);
  run.add(one); run.add(two);
  const [x, y] = await Promise.all([run.stop('first'), run.stop('second')]);
  expect(x).toEqual({ run: 'a', ended: ['one'], left: ['two'] });
  expect(y).toBe(x);
  expect([one.asked(), two.asked()]).toEqual([1, 1]);
  expect(stopSentence(x)).toBe('Stopped: 1 ended, 1 still running: two.');
  expect(await stopTeamsOf('chat', 'again')).toEqual([]);
});

test('who joins after the stop is stopped too, and who cannot tell is not called ended', async () => {
  const run = openTeamRun({ id: 'b' }, { waitMs: 20, lookEveryMs: 2 }), late = member('late');
  run.add({ id: 'x', name: 'silent', running() { throw new Error('no answer'); }, stop() { throw new Error('no answer'); } });
  const stop = run.stop('now');
  run.add(late);
  expect(await stop).toEqual({ run: 'b', ended: ['late'], left: ['silent'] });
});

test('a run that ended by itself is not stopped', async () => {
  const run = openTeamRun({ id: 'c' }), one = member('one');
  run.add(one); run.end();
  expect(await run.stop('late')).toEqual({ run: 'c', ended: [], left: [] });
  expect(one.asked()).toBe(0);
});

test('only the whole sentence stops', () => {
  for (const yes of ['멈춰', '멈춰 줘.', ' Stop! ', 'stop it']) expect(saysStopTeam(yes)).toBe(true);
  for (const no of ['버스가 멈춰 있어', 'where does the bus stop', '', '멈춰야 할까?']) expect(saysStopTeam(no)).toBe(false);
});

test('a line holds no key, no path outside the project and no computer', () => {
  const said = lineText(`see /work/app/src/a.ts, /etc/passwd, ~/x/y, C:\\Users\\kim\\z.txt on 10.1.2.3, box.tail1.ts.net and ${hostname()} with sk-proj-abcdefghijklmnopqrstuvwxyz123456`, 1000, '/work/app');
  expect(said).toContain('see src/a.ts,');
  for (const word of ['/etc', '~/x', 'kim', '10.1.2.3', 'ts.net', hostname(), 'abcdefghij']) expect(said).not.toContain(word);
  expect(lineText('a and/or b 1/2 https://example.com/a/b', 100)).toBe('a and/or b 1/2 https://example.com/a/b');
});

test('a member keeps its place for a second part; two at once get two places', () => {
  const lines: TeamLine[] = [], run = teamRunLines({ append: rows => { lines.push(...rows); } });
  const one = run.member('maker', 'a'), two = run.member('maker', 'a');
  one.started(); one.ended('done'); two.started();
  run.member('maker', 'c');
  expect(lines.filter(line => line.type === 'member.joined')).toHaveLength(2);
  expect(lines.filter(line => line.type === 'assign').map(line => (line.tasks as string[])[0])).toEqual(['a', 'a (2)', 'c']);
});
