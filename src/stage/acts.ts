import { readFile } from 'node:fs/promises';
import { parseTalk } from './runner.js';

export async function readTalk(path: string) {
  try { return parseTalk(await readFile(path, 'utf8')); }
  catch (e) { return { ok: false as const, why: `Cannot read talk: ${e instanceof Error ? e.message : String(e)}` }; }
}
