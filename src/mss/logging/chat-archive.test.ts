import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyChatLogs, loadChatLogPolicy, planChatLogs, runChatArchive } from './chat-archive.js';

const policy = loadChatLogPolicy();
const NOW = Date.parse('2026-12-22T12:00:00Z');
const inDir = (files: string[], run: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-archive-'));
  try { for (const f of files) writeFileSync(join(dir, f), `body of ${f}\n`); run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const FILES = ['chat-20261101010101.log', 'chat-20261201010101.log', 'chat-20261201020202.1.log', 'chat-20261221010101.log', 'debug-20261101010101.log', 'chat-notes.log'];

test('every old day is bundled and nothing is lost; recent and other files stay', () => inDir(FILES, dir => {
  const plan = planChatLogs(dir, policy, NOW);
  expect(plan.map(d => [d.day, d.files.length])).toEqual([['20261101', 1], ['20261201', 2]]);
  expect(applyChatLogs(dir, plan).map(r => [r.files, r.error])).toEqual([[1, undefined], [2, undefined]]);
  expect(readdirSync(dir).sort()).toEqual(['chat-20261101.tar.gz', 'chat-20261201.tar.gz', 'chat-20261221010101.log', 'chat-notes.log', 'debug-20261101010101.log']);
  expect(spawnSync('tar', ['-tzf', join(dir, 'chat-20261201.tar.gz')], { encoding: 'utf8' }).stdout.trim().split('\n')).toEqual(['chat-20261201010101.log', 'chat-20261201020202.1.log']);
  expect(spawnSync('tar', ['-xzOf', join(dir, 'chat-20261201.tar.gz'), 'chat-20261201010101.log'], { encoding: 'utf8' }).stdout).toBe('body of chat-20261201010101.log\n');
  // a file of a bundled day that shows up later gets its own bundle; the first one is not replaced, however old it gets
  writeFileSync(join(dir, 'chat-20261201030303.log'), 'late\n');
  applyChatLogs(dir, planChatLogs(dir, policy, Date.parse('2027-12-22T00:00:00Z')).filter(d => d.day === '20261201'));
  expect(readdirSync(dir).filter(f => f.startsWith('chat-20261201')).sort()).toEqual(['chat-20261201.2.tar.gz', 'chat-20261201.tar.gz']);
}));

test('a day that does not read back the same keeps every file', () => inDir(FILES, dir => {
  const day = planChatLogs(dir, policy, NOW).find(d => d.day === '20261201')!;
  const kept = (files: string[]) => {
    const [r] = applyChatLogs(dir, [{ ...day, files }]);
    expect(r!.error).toBeTruthy();
    expect(day.files.every(f => existsSync(join(dir, f)))).toBe(true);
    expect(readdirSync(dir).filter(f => f.includes('.tar.gz') || f.endsWith('.tmp'))).toEqual([]);
  };
  kept([...day.files, 'chat-20261201999999.log']); // a file that is not there
  symlinkSync('chat-notes.log', join(dir, 'chat-20261201040404.log')); // unpacks as a link to nothing, not as the same bytes
  kept([...day.files, 'chat-20261201040404.log']);
}));

test('without --apply nothing changes', () => inDir(FILES, dir => {
  const out: string[] = [];
  expect(runChatArchive([dir], { json: true }, l => out.push(l), policy, NOW)).toBe(0);
  expect(JSON.parse(out[0]!)).toMatchObject({ applied: false, archive: { days: 2, files: 3 } });
  expect(readdirSync(dir).sort()).toEqual([...FILES].sort());
}));
