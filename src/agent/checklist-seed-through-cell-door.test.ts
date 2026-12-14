import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, seedFromRoadmap } from '../release-loop/checklist.js';

const version = '9.9.9';
const row = '| K1 | Missing completion criterion | 🟡 |';
let root: string;

function isolate(): void {
  root = mkdtempSync(join(tmpdir(), 'checklist-seed-'));
  setElanousConfigDir(root);
}

afterEach(() => {
  resetElanousConfigDir();
  rmSync(root, { recursive: true, force: true });
});

test('roadmap seed refuses a row without completion evidence through the add door', () => {
  isolate();
  expect(() => addItem(version, {
    id: 'K1',
    title: 'Missing completion criterion',
    origin: { by: 'hand', via: 'cli' },
  })).toThrow('완료 증명(doneProof');
  expect(() => seedFromRoadmap(version, row)).toThrow('완료 증명(doneProof');
  expect(listChecklist(version)).toMatchObject({ items: [], history: [] });
});

test('roadmap seed refuses an ID already used by another version', () => {
  isolate();
  addItem('9.9.8', { id: 'K1', title: 'Existing cell' });
  expect(() => seedFromRoadmap(version, row)).toThrow('다른 판에 이미 있는 칸: K1');
  expect(listChecklist(version)).toMatchObject({ items: [], history: [] });
});
