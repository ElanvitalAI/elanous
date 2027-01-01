// demo-PRACTICE-SIMPLE-TRACKS — the Practice policy loads, uses only shell-free checks (Windows), and seeding never overwrites.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCopilotPractice, parseCopilotPractice, seedPractice } from './practice.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'practice-')); roots.push(d); return d; };

describe('copilot practice tracks', () => {
  test('MICE · Design · three Management & site support choices, 10 minutes each, file and judge checks only, every judge path is a seed or a deliverable', () => {
    const tracks = loadCopilotPractice();
    expect(tracks.map((t) => [t.id, t.track, t.minutes])).toEqual([
      ['mice-rfp', 'MICE', 10], ['design-booth', 'Design', 10],
      ['mgmt-notice', 'Management & site support', 10], ['mgmt-quote', 'Management & site support', 10], ['mgmt-fnb', 'Management & site support', 10],
    ]);
    expect(tracks.map((t) => Object.keys(t.seed))).toEqual([['rfp.md'], ['booth.svg'], ['guideline.md'], ['items.csv', 'orders.csv'], ['brief.md']]);
    for (const t of tracks) {
      expect(t.doneWhen.every((c) => c.kind === 'file' || c.kind === 'judge')).toBe(true);
      for (const c of t.doneWhen) if (c.kind === 'judge') for (const p of c.paths) expect(p.includes('\\') || p.startsWith('/')).toBe(false);
    }
  });

  test('seeding writes the files into an empty folder and keeps a file already there', () => {
    const [mice] = loadCopilotPractice();
    const dir = tmp();
    expect(seedPractice(mice!, dir)).toEqual({ written: ['rfp.md'], kept: [] });
    expect(readFileSync(join(dir, 'rfp.md'), 'utf8')).toContain('R6.');
    writeFileSync(join(dir, 'rfp.md'), 'my own notes\n');
    expect(seedPractice(mice!, dir)).toEqual({ written: [], kept: ['rfp.md'] });
    expect(readFileSync(join(dir, 'rfp.md'), 'utf8')).toBe('my own notes\n');
    expect(readdirSync(dir)).toEqual(['rfp.md']);
  });

  test('a command check, a path out of the folder or a repeated id is refused at load', () => {
    const base = (checks: string) => `tracks:\n  - { id: t1, track: T, label: L, minutes: 10, goal: g, deliverable: d, seed: { a.md: x }, doneWhen: [${checks}] }\n`;
    expect(() => parseCopilotPractice(base('{ id: c1, kind: command, argv: [python3, t.py] }'))).toThrow(/file or judge/);
    expect(() => parseCopilotPractice(base('{ id: c1, kind: file, path: ../x.md }'))).toThrow();
    expect(() => parseCopilotPractice(base('{ id: c1, kind: file, path: a.md }, { id: c1, kind: file, path: b.md }'))).toThrow(/repeat/);
    expect(() => parseCopilotPractice(base('{ id: c1, kind: file, path: a.md }').replace('a.md: x', '../a.md: x'))).toThrow(/inside the folder/);
  });
});
