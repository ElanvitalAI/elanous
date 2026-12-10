import { afterEach, expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { registerReleaseChecklistReadCommands } from '../cli/release-checklist-read-cli.js';
import { addItem, setItem, setItems } from './checklist.js';
import { readChecklistAuditSnapshot } from '../ux-sim/sim-world/judging/jud-green-credential.js';

const roots: string[] = [];
afterEach(() => { resetElanousConfigDir(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('list JSON omits history by default and preserves all other fields with --history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'checklist-slim-')); roots.push(root); setElanousConfigDir(root);
  addItem('0.4.7', { id: 'SLIM', title: 'Slim test' });
  setItem('0.4.7', 'SLIM', { status: 'red' }, 'OP');
  const run = async (extra: string[]) => {
    const chunks: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { chunks.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    try { const program = new Command(); registerReleaseChecklistReadCommands(program); await program.parseAsync(['release', 'checklist', 'list', '--version', '0.4.7', '--json', ...extra], { from: 'user' }); return JSON.parse(chunks.join('')); }
    finally { output.mockRestore(); }
  };
  const slim = await run([]);
  expect(slim).not.toHaveProperty('history');
  const full = await run(['--history']);
  expect(full.history.map((row: { id: string }) => row.id)).toContain('SLIM');
  const { history, ...rest } = full;
  expect(slim).toEqual(rest);
  expect(slim.items[0].status).toBe('red');
  const observations: string[] = [];
  expect(readChecklistAuditSnapshot(JSON.stringify(slim), line => observations.push(line))).toBeNull();
  expect(observations).toEqual(['checklist.list history omitted; audit unavailable']);
  expect(readChecklistAuditSnapshot(JSON.stringify(full), line => observations.push(line))?.history).toEqual(history);
});

// #44449 review: the size line of the done-when, on a board shaped like 0.4.7 (many cells, history dominating the bytes)
test('a history-heavy board: list --json stays under 0.5 MB without history, states equal, owner filter and status unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'checklist-slim-size-')); roots.push(root); setElanousConfigDir(root);
  const ids = Array.from({ length: 200 }, (_, i) => `SIZE-${String(i).padStart(3, '0')}`);
  for (const id of ids) addItem('0.4.7', { id, title: `Size fixture ${id}`, owner: id.endsWith('0') ? 'OP' : 'TC' });
  for (let round = 0; round < 5; round++) setItems('0.4.7', ids, { evidence: `round ${round} · ${'receipt line '.repeat(60)}` }, 'OP');
  const run = async (args: string[]) => {
    const chunks: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { chunks.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    try { const program = new Command(); registerReleaseChecklistReadCommands(program); await program.parseAsync(['release', 'checklist', ...args, '--version', '0.4.7', '--json'], { from: 'user' }); return chunks.join(''); }
    finally { output.mockRestore(); }
  };
  const slimText = await run(['list']);
  const fullText = await run(['list', '--history']);
  expect(Buffer.byteLength(fullText)).toBeGreaterThan(512 * 1024); // the fixture is history-heavy like 0.4.7
  expect(Buffer.byteLength(slimText)).toBeLessThanOrEqual(512 * 1024);
  const slim = JSON.parse(slimText); const full = JSON.parse(fullText);
  expect(slim.items.map((i: { id: string; status: string }) => [i.id, i.status])).toEqual(full.items.map((i: { id: string; status: string }) => [i.id, i.status]));
  const owned = JSON.parse(await run(['list', '--owner', 'OP']));
  expect(owned).not.toHaveProperty('history');
  expect(owned.items).toHaveLength(20);
  expect(JSON.parse(await run(['status']))).toHaveProperty('history'); // status --json is not part of this change
}, 120_000);
