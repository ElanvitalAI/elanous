// The release stops when a published file names the closed folder. This says it when the change lands, not at the cut.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLOSED_FOLDER, closedCallers, closedNames } from '../../src/closed-folder.js';
import { loadExportConfig, selectExportFiles } from '../public-export.js';

const root = resolve(import.meta.dir, '../..');
const git = (...args: string[]): string[] => {
  const said = Bun.spawnSync(['git', ...args], { cwd: root });
  if (!said.success && !(args[0] === 'grep' && said.exitCode === 1)) throw new Error(`git ${args[0]}: ${said.stderr}`); // grep: 1 = nothing found
  return said.stdout.toString().split('\n').filter(Boolean);
};

test('no file of the closed folder is on the public list, and no published file names one', () => {
  const tracked = git('ls-files');
  const published = new Set(selectExportFiles(tracked, loadExportConfig(root), root));
  expect(published.size).toBeGreaterThan(0);
  expect(closedNames([...published])).toEqual([]);
  const naming = git('grep', '-lI', '-F', `/${CLOSED_FOLDER}/`).filter((file) => published.has(file));
  expect(closedCallers(naming, (file) => readFileSync(join(root, file), 'utf8'))).toEqual([]);
}, 120_000);
