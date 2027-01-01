import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { openDoor, readKept } from '../hq-door/kept.js';
import { OUTSIDE_PARTS, partIsClosed } from '../hq-door/outside.js';
import { registerHqDoorCommands } from './hq-door-cli.js';

test('a part that is not ready is refused by the command; the others open and shut; a made-up name is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-door-cli-')), said: string[] = [];
  try {
    setElanousConfigDir(dir); openDoor('hq.example.app', 'wss://relay.example.app', dir, dir);
    const say = async (...words: string[]): Promise<void> => { const program = new Command(); registerHqDoorCommands(program, { out: () => undefined, fail: (line) => said.push(line) }); await program.parseAsync(['hq-door', 'part', ...words], { from: 'user' }); };
    for (const part of OUTSIDE_PARTS) {
      await say(part, 'on'); expect(readKept(dir).parts.includes(part)).toBe(!partIsClosed(part));
      await say(part, 'off'); expect(readKept(dir).parts).toEqual([]);
    }
    await say('terminals', 'on'); expect(readKept(dir).parts).toEqual([]);
    expect(said).toHaveLength(OUTSIDE_PARTS.filter(partIsClosed).length + 1);
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});
