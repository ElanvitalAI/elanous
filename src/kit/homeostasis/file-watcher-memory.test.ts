import { expect, test } from 'bun:test';
import { parseFileWatcherMemory } from './file-watcher-memory.js';

test('top MEM and uptime are parsed without inventing a reading', () => {
  expect(parseFileWatcherMemory('84G\n12:00  up 4 days, 3 users\n')).toEqual({ gb: 84, uptime: '12:00  up 4 days, 3 users' });
  expect(parseFileWatcherMemory('8192M+\n12:00 up 1 day\n')?.gb).toBe(8);
  expect(parseFileWatcherMemory('0K\n12:00 up 1 day\n')?.gb).toBe(0);
  for (const bad of ['', 'unknown', '84G\n', 'broken\n12:00 up 1 day', '84G\n85G\n12:00 up 1 day']) expect(parseFileWatcherMemory(bad)).toBeNull();
});
