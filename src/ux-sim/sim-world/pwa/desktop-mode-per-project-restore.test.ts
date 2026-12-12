import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';

test('project switching restores the remembered mode in the registered scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'desktop-mode-restore-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'pwa', only: 'DESKTOP-MODE-PER-PROJECT-RESTORE', engine: 'legacy', seed, stateRoot, runId: `desktop-mode-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.ok).toBe(true);
      const row = result.scenarios[0]!;
      expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'pwa.desktop-mode-per-project-restore', data: { restored: 'chat', terminal: 'terminal', sameProject: 'switch', newChat: true } }));
    }
    const cli = await simCli(['--test', stateRoot, '--config-dir', stateRoot, 'sim', 'world', 'run', 'pwa', '--only', 'DESKTOP-MODE-PER-PROJECT-RESTORE', '--seed', '1', '--run-id', 'desktop-mode-cli'], { mode: 'spawn', stateRoot, configRoot: stateRoot, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000 });
    if (cli.exitCode !== 0) throw new Error(`scene CLI failed (${cli.exitCode}): ${cli.stdout}\n${cli.stderr}`);
    const summary = JSON.parse(readFileSync(join(stateRoot, 'sim-world', 'desktop-mode-cli', 'summary.json'), 'utf8'));
    expect(summary.scenarios).toHaveLength(1);
    expect(summary.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass' });
    const events = readFileSync(join(summary.scenarios[0].dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('\"restored\":\"chat\"');
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 90000);
