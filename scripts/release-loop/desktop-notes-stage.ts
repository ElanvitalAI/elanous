import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFeedPolicy } from './desktop-feed-publish.js';
import { validateUserNotes, writeStagedJson } from './desktop-user-notes.js';

export function stageUserNotes(source: string, stagedDir: string) {
  const json = JSON.parse(readFileSync(source, 'utf8'));
  const result = validateUserNotes(json);
  if (!result.ok) throw new Error(result.errors.join(', '));
  const dir = join(stagedDir, loadFeedPolicy().notes.publish_staged_dir);
  mkdirSync(dir, { recursive: true });
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected a notes directory');
  const file = join(dir, json.version + '.json');
  writeStagedJson(file, json);
  return file;
}

if (import.meta.main) {
  try {
    const [, , source, stagedDir] = process.argv;
    if (!source || !stagedDir) throw new Error('Usage: bun desktop-notes-stage.ts <notes.json> <staged-dir>');
    console.log(stageUserNotes(source, stagedDir));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Could not stage notes');
    process.exitCode = 1;
  }
}
