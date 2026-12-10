import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const SCENE = 'LIVE-SHADOW-GIT';

test('desktop-bundled-git/LIVE-SHADOW-GIT proves system-present, bundled-fallback, and failure preservation', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'live-shadow-git-sim-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'desktop-bundled-git',
      seed: 1,
      engine: 'graph',
      only: SCENE,
      runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'desktop-bundled-git', 'live-shadow-git.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: SCENE })]);

    const events = readFileSync(join(runDir, SCENE, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; data: Record<string, unknown> });
    const recorded = events.find((e) => e.kind === 'desktop-bundled-git.live-shadow');
    expect(recorded).toBeDefined();
    expect(recorded?.data.processPathUnchanged).toBe(true);
    expect(recorded?.data.systemPresent).toEqual(expect.objectContaining({
      source: 'system',
      selectedMatchesExpected: true,
      worktreeRestored: true,
    }));
    expect(recorded?.data.systemAbsent).toEqual(expect.objectContaining({
      source: 'bundled',
      skippedAppleCltShim: true,
      selectedMatchesExpected: true,
      worktreeRestored: true,
    }));
    expect(recorded?.data.executableFailure).toEqual(expect.objectContaining({
      copyFallbackMode: 'copy',
      originalFilesPreserved: true,
    }));
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
