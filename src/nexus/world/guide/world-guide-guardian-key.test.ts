import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { refreshWorldGuide } from './live.js';
import { writerKeyPath } from '../guard.js';
import { Command } from 'commander';
import { registerWorldDesiredCommands } from '../world-subcommands.js';

describe('world guide missing guardian key', () => {
  test('reports approval-gated recovery, then an explicit issue unblocks the next tick', async () => {
    const root = mkdtempSync(join(process.cwd(), '.guide-key-test-'));
    try {
      const result = refreshWorldGuide(root, { adapter: 'single-pc', io: null });
      expect(result.ok).toBe(false);
      expect(result.line).toContain('no-key');
      expect(result.line).toContain('approval');
      expect(result.line).toContain('eln world key issue --subject GUARDIAN');
      expect(existsSync(writerKeyPath(root, 'GUARDIAN'))).toBe(false);
      const snapshot = JSON.parse(readFileSync(join(root, 'loop-agents/guardian/world-guide.json'), 'utf8'));
      expect(snapshot.ageMin).toBeNull();
      const world = new Command('world');
      const output: string[] = [];
      registerWorldDesiredCommands(world, { stateRoot: root, out: line => output.push(line) });
      await world.parseAsync(['node', 'world', 'key', 'issue', '--subject', 'GUARDIAN']);
      const key = readFileSync(writerKeyPath(root, 'GUARDIAN'), 'utf8');
      await world.parseAsync(['node', 'world', 'key', 'issue', '--subject', 'GUARDIAN']);
      expect(readFileSync(writerKeyPath(root, 'GUARDIAN'), 'utf8')).toBe(key);
      const next = refreshWorldGuide(root, { adapter: 'single-pc', io: null });
      expect(next.ok).toBe(true);
      expect(next.version).toBe(1);
      expect(JSON.parse(readFileSync(join(root, 'loop-agents/guardian/world-guide.json'), 'utf8')).ageMin).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
